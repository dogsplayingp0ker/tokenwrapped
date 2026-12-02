// Crush (charmbracelet/crush): one SQLite DB per project, <project>/.crush/crush.db. Projects are found through
// Crush's own index, projects.json in its global data dir ($CRUSH_GLOBAL_DATA, else $XDG_DATA_HOME/crush, else
// %LOCALAPPDATA%\crush on Windows, else ~/.local/share/crush), plus ~/.crush and the global workspace's .crush.
// Format verified against Crush v0.104.0 (live run) and its source (internal/db, internal/message, internal/agent).
//  - sessions: one row per chat; subagent and title chats carry parent_session_id. prompt_tokens / completion_tokens
//    are overwritten after every model step (they hold the last step's context size and output, which is what
//    `crush stats` sums), so Crush keeps no per-message or cumulative token counts. Each chat therefore yields one
//    `unsplit` usage event of prompt_tokens + completion_tokens: a lower bound for multi-step chats.
//  - messages: role user | assistant | tool; `parts` is JSON [{type, data}]. Prompts are user text parts that aren't
//    hidden continuations, shell commands (! mode) or subagent reports; tool calls are assistant "tool_call" parts.
// Subagent chats (id "<msg>$$<toolCall>") and title chats count toward their root chat and never yield prompts.
import fs from "node:fs";
import path from "node:path";
import { HOME, exists, tryJSON, num, withSqlite } from "../util.js";

export const id = "crush";
export const label = "Crush";

function dataDir() {
  if (process.env.CRUSH_GLOBAL_DATA) return process.env.CRUSH_GLOBAL_DATA;
  if (process.env.XDG_DATA_HOME) return path.join(process.env.XDG_DATA_HOME, "crush");
  if (process.platform === "win32") return path.join(process.env.LOCALAPPDATA || path.join(HOME, "AppData", "Local"), "crush");
  return path.join(HOME, ".local", "share", "crush");
}

/** [{db, cwd}] for every known project DB, deduped by real path. */
function projectDbs() {
  const base = dataDir();
  const out = [], seen = new Set();
  const add = (dir, cwd) => {
    const db = path.join(dir, "crush.db");
    let real;
    try { real = fs.realpathSync(db); } catch { return; }
    if (seen.has(real)) return;
    seen.add(real);
    out.push({ db, cwd: cwd || (path.basename(dir) === ".crush" ? path.dirname(dir) : null) });
  };
  let list = null;
  try { list = JSON.parse(fs.readFileSync(path.join(base, "projects.json"), "utf8")); } catch {}
  for (const p of Array.isArray(list?.projects) ? list.projects : []) {
    if (typeof p?.data_dir === "string" && p.data_dir) add(p.data_dir, typeof p.path === "string" ? p.path : null);
  }
  add(path.join(base, ".crush"), base);
  add(path.join(HOME, ".crush"), HOME);
  return out;
}

const ms = (t) => (num(t) > 1e12 ? num(t) : num(t) * 1000); // Crush stores unix seconds

export async function collect(sink) {
  let files = 0;
  const seenTool = new Set();
  for (const { db, cwd } of projectDbs()) {
    if (!exists(db)) continue;
    const ok = await withSqlite(db, (h) => readDb(h, cwd, sink, seenTool));
    if (ok) files++;
  }
  return { files };
}

function readDb(db, cwd, sink, seenTool) {
  const tables = new Set(db.prepare("select name from sqlite_master where type = 'table'").all().map((r) => r.name));
  if (!tables.has("sessions") || !tables.has("messages")) return false;
  const sessions = new Map();
  for (const r of db.prepare("select id, parent_session_id parent, prompt_tokens, completion_tokens, created_at from sessions").iterate())
    sessions.set(r.id, r);
  const rootOf = (sid) => {
    let root = sid, cur = sessions.get(sid);
    for (let hops = 0; cur?.parent && hops < 50; hops++) { root = cur.parent; cur = sessions.get(root); }
    return root;
  };
  const model = new Map(); // session id -> model of its latest assistant message
  for (const r of db.prepare(`select session_id, model from messages where role = 'assistant' and model is not null and model != ''
      order by created_at`).iterate()) model.set(r.session_id, r.model);

  for (const s of sessions.values()) {
    const tokens = num(s.prompt_tokens) + num(s.completion_tokens), ts = ms(s.created_at);
    if (tokens > 0 && ts) sink.usage({ source: id, ts, model: model.get(s.id), session: rootOf(s.id), cwd,
      input: 0, cacheRead: 0, cacheWrite: 0, output: 0, unsplit: tokens });
  }

  for (const r of db.prepare("select session_id, role, parts, created_at from messages where role in ('user', 'assistant')").iterate()) {
    const parts = tryJSON(r.parts), ts = ms(r.created_at);
    if (!Array.isArray(parts) || !ts) continue;
    if (r.role === "assistant") {
      for (const p of parts) {
        if (p?.type !== "tool_call" || !p.data?.name) continue;
        if (p.data.id) { if (seenTool.has(p.data.id)) continue; seenTool.add(p.data.id); }
        sink.tool({ source: id, ts: num(p.data.started_at_ms) || ts, name: p.data.name });
      }
      continue;
    }
    const s = sessions.get(r.session_id);
    if (s?.parent || parts.some((p) => p?.type === "shell_command" || p?.type === "sub_agent_report")) continue;
    const text = parts.filter((p) => p?.type === "text" && !p.data?.hidden && typeof p.data?.text === "string")
      .map((p) => p.data.text).join("\n").trim();
    if (text && !text.startsWith("<")) sink.prompt({ source: id, ts, session: r.session_id, cwd, text });
  }
  return true;
}
