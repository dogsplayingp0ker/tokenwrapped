// ZCode by Z.ai (zai-org/ZCode): the desktop app and the `zcode` CLI share one SQLite session DB, by default
// ~/.zcode/cli/db/db.sqlite on every OS; $ZCODE_SESSION_DB_PATH / $ZCODE_SESSION_DB or storage.sessionDbPath in
// ~/.zcode/cli/config.json move it. Format verified against ZCode CLI 0.18.0 (ZCode 4.0.0 source; live run).
//  - model_usage: one row per model request (retries are separate attempts), with provider/model ids and AI-SDK
//    usage: input_tokens INCLUDES cache reads and writes, output_tokens includes reasoning.
//  - session (parent_id set on subagent sessions, directory = cwd), message (JSON data: role, semantics.kind,
//    metadata.visibility) and part (JSON data: type text | tool | ...; tool parts carry `tool` and `callID`).
// Prompts are user messages of kind "user_prompt" (runtime reminders are model-only or another kind) in root sessions:
// a subagent's brief is also stored as a user prompt, so subagent sessions never yield prompts; their usage and tool
// calls count toward the root session. Conversations from the ACP era (ZCode <= 3.x snapshots in ~/.zcode/v2/sessions)
// hold no token counts and are not read.
import fs from "node:fs";
import path from "node:path";
import { HOME, exists, tryJSON, num, withSqlite } from "../util.js";

export const id = "zcode";
export const label = "ZCode";

/** Same resolution as ZCode's own: env, then the CLI user config, then the default; relative paths can't be mirrored. */
function dbPaths() {
  const expand = (p) => {
    p = typeof p === "string" ? p.trim() : "";
    if (p.startsWith("~/") || p.startsWith("~\\")) return path.join(HOME, p.slice(2));
    return path.isAbsolute(p) ? p : null;
  };
  const cfg = tryJSON((() => { try { return fs.readFileSync(path.join(HOME, ".zcode", "cli", "config.json"), "utf8"); } catch { return ""; } })());
  return [
    expand(process.env.ZCODE_SESSION_DB_PATH || process.env.ZCODE_SESSION_DB),
    expand(cfg?.storage?.sessionDbPath),
    path.join(HOME, ".zcode", "cli", "db", "db.sqlite"),
  ].filter(Boolean);
}

export async function collect(sink) {
  let files = 0;
  const seen = new Set();
  for (const file of dbPaths()) {
    if (!exists(file)) continue;
    const real = fs.realpathSync(file);
    if (seen.has(real)) continue;
    seen.add(real);
    if (await withSqlite(file, (db) => readDb(db, sink))) files++;
  }
  return { files };
}

function readDb(db, sink) {
  const tables = new Set(db.prepare("select name from sqlite_master where type = 'table'").all().map((r) => r.name));
  if (!tables.has("session")) return false;
  const sessions = new Map();
  for (const r of db.prepare("select id, parent_id, directory from session").iterate()) sessions.set(r.id, r);
  const resolve = (sid) => {
    let root = sid, cur = sessions.get(sid);
    for (let hops = 0; cur?.parent_id && hops < 50; hops++) { root = cur.parent_id; cur = sessions.get(root); }
    return { session: root, child: root !== sid, cwd: sessions.get(sid)?.directory || cur?.directory || null };
  };

  if (tables.has("model_usage")) {
    for (const r of db.prepare(`select session_id, model_id, started_at, input_tokens, output_tokens,
        cache_creation_input_tokens, cache_read_input_tokens from model_usage`).iterate()) {
      const cacheRead = num(r.cache_read_input_tokens), cacheWrite = num(r.cache_creation_input_tokens);
      const input = Math.max(0, num(r.input_tokens) - cacheRead - cacheWrite), output = num(r.output_tokens);
      const ts = num(r.started_at);
      if (!ts || input + output + cacheRead + cacheWrite === 0) continue;
      const s = resolve(r.session_id);
      sink.usage({ source: id, ts, model: r.model_id, session: s.session, cwd: s.cwd, input, cacheRead, cacheWrite, output });
    }
  }

  if (!tables.has("message") || !tables.has("part")) return true;
  const seenTool = new Set();
  for (const r of db.prepare(`select session_id, time_created, json_extract(data, '$.tool') name, json_extract(data, '$.callID') call,
      json_extract(data, '$.state.time.start') start from part where json_extract(data, '$.type') = 'tool'`).iterate()) {
    if (!r.name) continue;
    if (r.call) { if (seenTool.has(r.call)) continue; seenTool.add(r.call); }
    sink.tool({ source: id, ts: num(r.start) || num(r.time_created), name: r.name });
  }

  let cur = null;
  const flush = () => {
    const text = cur?.texts.join("\n").trim();
    if (text && !text.startsWith("<")) sink.prompt({ source: id, ts: cur.ts, session: cur.session, cwd: cur.cwd, text });
  };
  for (const r of db.prepare(`select m.id, m.session_id, m.time_created, json_extract(m.data, '$.semantics.kind') kind,
      json_extract(m.data, '$.metadata.visibility') visibility, json_extract(p.data, '$.text') text,
      json_extract(p.data, '$.synthetic') synthetic, json_extract(p.data, '$.ignored') ignored
    from message m join part p on p.message_id = m.id
    where json_extract(m.data, '$.role') = 'user' and json_extract(p.data, '$.type') = 'text'
    order by m.id, p.sequence, p.id`).iterate()) {
    if (cur?.id !== r.id) {
      flush();
      const s = resolve(r.session_id);
      const human = !s.child && (r.kind == null || r.kind === "user_prompt") && r.visibility !== "model-only";
      cur = human ? { id: r.id, ts: num(r.time_created), session: s.session, cwd: s.cwd, texts: [] } : { id: r.id, texts: [] };
    }
    if (cur.ts && typeof r.text === "string" && !r.synthetic && !r.ignored) cur.texts.push(r.text);
  }
  flush();
  return true;
}
