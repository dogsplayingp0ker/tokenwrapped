// Format verified against Warp source (warpdotdev/warp @ 6d29ad6, crates/persistence); no live run (Warp's agent
// needs a Warp account).
// Warp keeps agent conversations in warp.sqlite:
//   macOS   ~/Library/Group Containers/2BBY89MBSN.dev.warp/Library/Application Support/dev.warp.Warp-{Stable,Preview}/
//           (older builds: ~/Library/Application Support/dev.warp.Warp-{Stable,Preview}/)
//   Linux   $XDG_STATE_HOME (default ~/.local/state)/warp-terminal{,-preview}/
//   Windows %LOCALAPPDATA%\warp\{Warp,WarpPreview}\data\
// plus a tui/ subfolder of each for the warp-tui front end.
// agent_conversations.conversation_data (JSON) holds conversation_usage_metadata.token_usage: per model, cumulative
// warp_tokens + byok_tokens + custom_endpoint_tokens for the whole conversation, with no input/output/cache split,
// so each (conversation, model) becomes one `unsplit` entry dated at the conversation's first exchange.
// tool_usage_metadata counts tool calls per kind (run_command_stats.count, ...).
// ai_queries: one row per exchange; input is [{Query: {text}}] for typed queries (agent-internal inputs are not stored).
// Child agents name their parent in parent_agent_id (the parent's server_conversation_token): their tokens count
// toward the parent and they have no prompts. A fork (forked_from_server_conversation_token) starts with a copy of
// its source's usage and exchanges; both are subtracted when the source is on disk.
import path from "node:path";
import { HOME, exists, tryJSON, num, withSqlite } from "../util.js";

export const id = "warp";
export const label = "Warp";

function databases() {
  let dirs;
  if (process.platform === "darwin") {
    const group = path.join(HOME, "Library", "Group Containers", "2BBY89MBSN.dev.warp", "Library", "Application Support");
    const legacy = path.join(HOME, "Library", "Application Support");
    dirs = ["dev.warp.Warp-Stable", "dev.warp.Warp-Preview"].flatMap((b) => [path.join(group, b), path.join(legacy, b)]);
  } else if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA || path.join(HOME, "AppData", "Local");
    dirs = ["Warp", "WarpPreview"].map((a) => path.join(local, "warp", a, "data"));
  } else {
    const state = process.env.XDG_STATE_HOME || path.join(HOME, ".local", "state");
    dirs = ["warp-terminal", "warp-terminal-preview"].map((a) => path.join(state, a));
  }
  return dirs.flatMap((d) => [path.join(d, "warp.sqlite"), path.join(d, "tui", "warp.sqlite")]).filter(exists);
}

/** Diesel Timestamp "2026-11-24 09:15:02.123456", stored in UTC. */
const utc = (s) => (typeof s === "string" ? Date.parse(s.replace(" ", "T").replace(/(\.\d{3})\d+/, "$1") + "Z") || 0 : 0);

const usageOf = (meta) => {
  const by = new Map();
  for (const u of meta?.token_usage || []) {
    const n = num(u.warp_tokens ?? u.total_tokens) + num(u.byok_tokens) + num(u.custom_endpoint_tokens);
    if (u.model_id && n > 0) by.set(u.model_id, (by.get(u.model_id) || 0) + n);
  }
  return by;
};
const toolsOf = (meta) => {
  const by = new Map();
  for (const [k, v] of Object.entries(meta?.tool_usage_metadata || {})) if (num(v?.count) > 0) by.set(k.replace(/_stats$/, ""), num(v.count));
  return by;
};

export async function collect(sink) {
  const convs = new Map(); // conversation_id -> { data, modified, queries: [] }
  for (const file of databases()) {
    await withSqlite(file, (db) => {
      for (const r of db.prepare("select conversation_id, conversation_data, last_modified_at from agent_conversations").iterate()) {
        if (!convs.has(r.conversation_id)) convs.set(r.conversation_id, { data: tryJSON(r.conversation_data) || {}, modified: utc(r.last_modified_at), queries: [] });
      }
      for (const r of db.prepare("select conversation_id, start_ts, input, working_directory from ai_queries order by start_ts").iterate()) {
        convs.get(r.conversation_id)?.queries.push({ ts: utc(r.start_ts), input: r.input, cwd: r.working_directory });
      }
    });
  }

  const byToken = new Map();
  for (const [cid, c] of convs) if (c.data.server_conversation_token) byToken.set(c.data.server_conversation_token, cid);
  const rootOf = (cid) => {
    for (let seen = new Set([cid]); ; ) {
      const parent = byToken.get(convs.get(cid)?.data.parent_agent_id);
      if (!parent || seen.has(parent)) return cid;
      seen.add(cid = parent);
    }
  };

  for (const [cid, c] of convs) {
    const session = rootOf(cid);
    const src = convs.get(byToken.get(c.data.forked_from_server_conversation_token));
    const copied = new Set(src?.queries.map((q) => `${q.ts}|${q.input}`));
    const own = c.queries.filter((q) => !copied.has(`${q.ts}|${q.input}`)); // a fork starts with its source's exchanges
    const ts = own[0]?.ts || c.modified;
    if (!ts) continue;
    const cwd = c.queries.find((q) => q.cwd)?.cwd || convs.get(session)?.queries.find((q) => q.cwd)?.cwd || null;
    const meta = c.data.conversation_usage_metadata;
    const baseTokens = usageOf(src?.data.conversation_usage_metadata), baseTools = toolsOf(src?.data.conversation_usage_metadata);
    for (const [model, n] of usageOf(meta)) {
      const unsplit = n - (baseTokens.get(model) || 0);
      if (unsplit > 0) sink.usage({ source: id, ts, model, session, cwd, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, unsplit });
    }
    for (const [name, n] of toolsOf(meta)) for (let i = n - (baseTools.get(name) || 0); i > 0; i--) sink.tool({ source: id, ts, name });
    if (c.data.parent_agent_id) continue;
    for (const q of own) {
      for (const input of tryJSON(q.input) || []) {
        const text = typeof input?.Query?.text === "string" ? input.Query.text.trim() : "";
        if (text) sink.prompt({ source: id, ts: q.ts, session, cwd: q.cwd || cwd, text });
      }
    }
  }
  return { files: convs.size };
}
