// Zed's agent panel (native "Zed Agent" threads): <data dir>/threads/threads.db, where the data dir is
// ~/Library/Application Support/Zed (macOS), $FLATPAK_XDG_DATA_HOME/zed, $XDG_DATA_HOME/zed or ~/.local/share/zed
// (Linux), %LOCALAPPDATA%\Zed (Windows). Threads run through external agents (Claude Code, Codex, Gemini over ACP) are
// stored by those tools and read by their own collectors.
// Format verified against Zed source (zed-industries/zed 990565e, crates/agent/src/db.rs, thread.rs, legacy_thread.rs)
// and the schema of a real threads.db; no live run (no headless agent).
//  - table threads(id, summary, updated_at, data_type, data, parent_id, folder_paths, folder_paths_order, created_at);
//    data is JSON, or zstd-compressed JSON when data_type = 'zstd' (needs Node >= 22.15 or a `zstd` binary).
//  - JSON v0.3.0 (agent2): messages [{User: {id, content: [{Text}|{Mention}|{Image}]}} | {Agent: {content: [{Text}|
//    {Thinking}|{ToolUse: {name}}]}} | "Resume" | {Compaction}], model {provider, model}, cumulative_token_usage,
//    subagent_context {parent_thread_id}. Older agent1 rows (version 0.1.0 / 0.2.0) hold messages [{role, segments,
//    tool_uses, is_hidden}] and the same cumulative_token_usage.
// cumulative_token_usage is the thread's running sum over every model request, already split (input excludes cache),
// so each thread yields one usage event at its creation time; per-request usage and message timestamps aren't kept, so
// prompts also carry the thread's creation time. Subagent threads count toward their root thread and yield no prompts.
import { execFileSync } from "node:child_process";
import path from "node:path";
import zlib from "node:zlib";
import { HOME, exists, tryJSON, num, withSqlite } from "../util.js";

export const id = "zed";
export const label = "Zed";

function dataDirs() {
  const env = process.env;
  return [
    path.join(HOME, "Library", "Application Support", "Zed"),
    env.FLATPAK_XDG_DATA_HOME && path.join(env.FLATPAK_XDG_DATA_HOME, "zed"),
    path.join(env.XDG_DATA_HOME || path.join(HOME, ".local", "share"), "zed"),
    path.join(env.LOCALAPPDATA || path.join(HOME, "AppData", "Local"), "Zed"),
  ].filter(Boolean);
}

export async function collect(sink) {
  let files = 0;
  for (const dir of new Set(dataDirs())) {
    const db = path.join(dir, "threads", "threads.db");
    if (!exists(db)) continue;
    files += (await withSqlite(db, (h) => readDb(h, sink))) || 0;
  }
  return { files };
}

let zstdCli = true;
function unzstd(buf) {
  if (zlib.zstdDecompressSync) return zlib.zstdDecompressSync(buf);
  if (!zstdCli) return null;
  try { return execFileSync("zstd", ["-dcq"], { input: buf, maxBuffer: 1 << 30, stdio: ["pipe", "pipe", "ignore"] }); } catch { zstdCli = false; return null; }
}

function decode(row) {
  let buf = row.data;
  if (buf == null) return null;
  if (typeof buf === "string") buf = Buffer.from(buf);
  if (row.data_type === "zstd") { try { buf = unzstd(buf); } catch { return null; } }
  return buf ? tryJSON(Buffer.from(buf).toString("utf8")) : null;
}

const time = (s) => { const t = Date.parse(s); return Number.isFinite(t) ? t : 0; };

function readDb(db, sink) {
  const cols = new Set(db.prepare("pragma table_info(threads)").all().map((c) => c.name));
  if (!cols.has("data")) return 0;
  const pick = (c) => (cols.has(c) ? c : "NULL");
  const threads = [];
  for (const r of db.prepare(`select id, updated_at, data_type, data, ${pick("parent_id")} parent_id,
      ${pick("folder_paths")} folder_paths, ${pick("created_at")} created_at from threads`).iterate()) {
    const d = decode(r);
    if (!d) continue;
    threads.push({ id: r.id, d, parent: r.parent_id || d.subagent_context?.parent_thread_id || null,
      ts: time(r.created_at) || time(r.updated_at) || time(d.updated_at),
      cwd: (r.folder_paths || "").split("\n")[0] || d.initial_project_snapshot?.worktree_snapshots?.[0]?.worktree_path || null });
  }
  const byId = new Map(threads.map((t) => [t.id, t]));
  const rootOf = (t) => {
    let sid = t.id, cur = t;
    for (let hops = 0; cur?.parent && hops < 50; hops++) { sid = cur.parent; cur = byId.get(sid); }
    return sid;
  };
  for (const t of threads) {
    if (!t.ts) continue;
    const { d } = t, session = rootOf(t), root = byId.get(session), cwd = t.cwd || root?.cwd || null;
    const u = d.cumulative_token_usage || {};
    const input = num(u.input_tokens), output = num(u.output_tokens);
    const cacheRead = num(u.cache_read_input_tokens), cacheWrite = num(u.cache_creation_input_tokens);
    if (input + output + cacheRead + cacheWrite > 0)
      sink.usage({ source: id, ts: t.ts, model: d.model?.model, session, cwd, input, cacheRead, cacheWrite, output });
    for (const m of Array.isArray(d.messages) ? d.messages : []) {
      if (!m || typeof m !== "object") continue;
      if (m.Agent) {
        for (const c of m.Agent.content || []) if (c?.ToolUse?.name) sink.tool({ source: id, ts: t.ts, name: c.ToolUse.name });
      } else if (m.User) {
        if (t.parent) continue;
        const text = (m.User.content || []).map((c) => (typeof c?.Text === "string" ? c.Text : "")).filter(Boolean).join("\n").trim();
        if (text && !text.startsWith("<")) sink.prompt({ source: id, ts: t.ts, session, cwd, text });
      } else if (typeof m.role === "string") { // agent1 format
        if (/^assistant$/i.test(m.role)) {
          for (const tu of m.tool_uses || []) if (tu?.name) sink.tool({ source: id, ts: t.ts, name: tu.name });
        } else if (/^user$/i.test(m.role) && !m.is_hidden && !t.parent) {
          const text = (m.segments || []).filter((s) => s?.type === "text" && typeof s.text === "string").map((s) => s.text).join("\n").trim();
          if (text && !text.startsWith("<")) sink.prompt({ source: id, ts: t.ts, session, cwd, text });
        }
      }
    }
  }
  return threads.length;
}
