// Goose (block/goose): <data>/sessions/sessions.db, where <data> is $GOOSE_PATH_ROOT/data, %APPDATA%\Block\goose\data
// on Windows, else $XDG_DATA_HOME/goose (~/.local/share/goose, macOS included). Verified live against goose 1.61.1.
//  - usage_ledger: one row per provider call {session_id, created_timestamp (unix s), model, input_tokens, output_tokens,
//    cache_read_tokens, cache_write_tokens, cost_source}. input_tokens INCLUDES cache reads and writes.
//    "carried_forward" rows are catch-up totals goose writes for usage recorded before the ledger existed: skipped.
//  - sessions: accumulated_* per-session totals (same input convention). The part the ledger doesn't explain
//    (sessions from before the ledger) is emitted once per session, dated at its created_at.
//  - messages: content_json blocks. User text blocks with metadata.userVisible are typed prompts (turn context and
//    subagent results are userVisible:false); assistant toolRequest blocks are tool calls.
// Sub-agent sessions (parent_session_id) count toward their root session and never yield prompts; neither do
// scheduled (recipe) or hidden sessions. Goose ≤1.9 kept sessions/<id>.jsonl (a metadata line, then messages); newer
// goose imports those into the DB but leaves the files, so a .jsonl is read only when its id is missing from the DB.
import fs from "node:fs";
import path from "node:path";
import { HOME, exists, lines, tryJSON, num, withSqlite } from "../util.js";

export const id = "goose";
export const label = "Goose";

function roots() {
  const dirs = [];
  const root = process.env.GOOSE_PATH_ROOT;
  if (root && path.isAbsolute(root)) dirs.push(path.join(root, "data", "sessions"));
  if (process.platform === "win32") dirs.push(path.join(process.env.APPDATA || path.join(HOME, "AppData", "Roaming"), "Block", "goose", "data", "sessions"));
  dirs.push(path.join(process.env.XDG_DATA_HOME || path.join(HOME, ".local", "share"), "goose", "sessions"));
  return [...new Set(dirs)];
}

/** "2026-12-02 12:32:06" (SQLite CURRENT_TIMESTAMP, UTC) or RFC 3339 -> ms */
const utc = (s) => (typeof s === "string" ? Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s.replace(" ", "T") : `${s.replace(" ", "T")}Z`) : num(s) * 1000) || 0;
const NO_PROMPTS = new Set(["sub_agent", "scheduled", "hidden"]);

export async function collect(sink) {
  let files = 0;
  const inDb = new Set();
  for (const dir of roots()) {
    const db = path.join(dir, "sessions.db");
    if (exists(db)) files += (await withSqlite(db, (d) => readDb(d, sink, inDb))) || 0;
  }
  for (const dir of roots()) {
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => n.endsWith(".jsonl")); } catch {}
    for (const n of names) {
      if (inDb.has(n.slice(0, -6))) continue;
      files++;
      await readLegacy(path.join(dir, n), sink);
    }
  }
  return { files };
}

/** Usage from goose's convention (input includes cache) to ours. Ledger rows and session totals share field names. */
function emitUsage(sink, ts, model, session, cwd, t) {
  const cacheRead = num(t.cache_read_tokens), cacheWrite = num(t.cache_write_tokens), output = num(t.output_tokens);
  const input = Math.max(0, num(t.input_tokens) - cacheRead - cacheWrite);
  const unsplit = !num(t.input_tokens) && !output ? num(t.total_tokens) : 0;  // providers that only report a total
  if (!ts || input + cacheRead + cacheWrite + output + unsplit <= 0) return;
  sink.usage({ source: id, ts, model, session, cwd, input, cacheRead, cacheWrite, output, ...(unsplit ? { unsplit } : {}) });
}

function emitMessage(sink, s, role, blocks, meta, ts) {
  if (!ts || !Array.isArray(blocks)) return;
  if (role === "assistant") {
    for (const b of blocks) {
      const name = b?.type === "toolRequest" && b.toolCall?.value?.name;
      if (name) sink.tool({ source: id, ts, name });
    }
  } else if (role === "user" && s.prompts && meta?.userVisible !== false) {
    const text = blocks.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n").trim();
    if (text && !text.startsWith("<")) sink.prompt({ source: id, ts, session: s.session, cwd: s.cwd, text });
  }
}

const TOTALS = ["input_tokens", "output_tokens", "total_tokens", "cache_read_tokens", "cache_write_tokens"];

function readDb(db, sink, inDb) {
  const tables = new Set(db.prepare("select name from sqlite_master where type = 'table'").all().map((r) => r.name));
  if (!tables.has("sessions")) return 0;
  const cols = new Set(db.prepare("pragma table_info(sessions)").all().map((c) => c.name));
  const pick = (c) => (cols.has(c) ? c : `NULL ${c}`);
  const rows = db.prepare(`select id, working_dir, created_at, ${pick("session_type")}, ${pick("parent_session_id")},
      ${pick("model_config_json")}, ${pick("schedule_id")}, ${[...TOTALS, ...TOTALS.map((c) => `accumulated_${c}`)].map(pick).join(", ")}
    from sessions`).all();
  const byId = new Map(rows.map((r) => [r.id, r]));
  const info = new Map();
  for (const r of rows) {
    inDb.add(r.id);
    let root = r, hops = 0;
    while (root.parent_session_id && byId.has(root.parent_session_id) && hops++ < 50) root = byId.get(root.parent_session_id);
    const child = root !== r || !!r.parent_session_id;
    info.set(r.id, {
      session: root.id, cwd: r.working_dir || root.working_dir || null,
      prompts: !child && !NO_PROMPTS.has(r.session_type) && !r.schedule_id,
      model: tryJSON(r.model_config_json)?.model_name || null,
    });
  }

  const ledgered = new Map(); // session id -> summed ledger fields
  if (tables.has("usage_ledger")) {
    for (const u of db.prepare(`select session_id, created_timestamp, model, ${TOTALS.join(", ")}, cost_source
        from usage_ledger order by id`).iterate()) {
      if (u.cost_source === "carried_forward") continue;
      const s = info.get(u.session_id) || { session: u.session_id, cwd: null };
      let sum = ledgered.get(u.session_id);
      if (!sum) ledgered.set(u.session_id, (sum = Object.fromEntries(TOTALS.map((c) => [c, 0]))));
      for (const c of TOTALS) sum[c] += num(u[c]);
      emitUsage(sink, num(u.created_timestamp) * 1000, u.model || s.model, s.session, s.cwd, u);
    }
  }
  for (const r of rows) {
    const acc = r.accumulated_total_tokens != null ? "accumulated_" : "";
    const sum = ledgered.get(r.id);
    const rest = Object.fromEntries(TOTALS.map((c) => [c, Math.max(0, num(r[acc + c]) - (sum ? sum[c] : 0))]));
    const s = info.get(r.id);
    emitUsage(sink, utc(r.created_at), s.model, s.session, s.cwd, rest);
  }

  if (tables.has("messages")) {
    for (const m of db.prepare("select session_id, role, content_json, created_timestamp, metadata_json from messages order by id").iterate()) {
      const s = info.get(m.session_id);
      if (s) emitMessage(sink, s, m.role, tryJSON(m.content_json), tryJSON(m.metadata_json), num(m.created_timestamp) * 1000);
    }
  }
  return rows.length;
}

async function readLegacy(file, sink) {
  let meta = null, first = true, firstTs = 0, s = null;
  for await (const line of lines(file)) {
    const d = tryJSON(line);
    if (!d) continue;
    if (first) {
      first = false;
      meta = d.role ? {} : d;
      s = { session: path.basename(file, ".jsonl"), cwd: meta.working_dir || null, prompts: !meta.schedule_id };
      if (!d.role) continue;
    }
    const ts = num(d.created) * 1000;
    firstTs ||= ts;
    emitMessage(sink, s, d.role, d.content, d.metadata, ts);
  }
  if (!meta) return;
  const acc = meta.accumulated_total_tokens != null ? "accumulated_" : "";
  const t = Object.fromEntries(TOTALS.map((c) => [c, meta[acc + c]]));
  emitUsage(sink, Date.parse(meta.created_at) || firstTs, meta.model_config?.model_name || null, s.session, s.cwd, t);
}
