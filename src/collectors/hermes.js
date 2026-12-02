// Hermes Agent (NousResearch/hermes-agent): <home>/state.db plus one per profile, <home>/profiles/<name>/state.db.
// <home> is $HERMES_HOME, else ~/.hermes (%LOCALAPPDATA%\hermes on Windows). Verified live against hermes-agent 0.19.0.
// Hermes keeps no per-call usage, only running totals:
//  - session_model_usage: one row per (session, model, billing route, task) with input_tokens (excludes cache),
//    output_tokens (includes reasoning; reasoning_tokens is a breakout), cache_read_tokens, cache_write_tokens and
//    first_seen. Emitted one event per row, dated at first_seen.
//  - sessions: the same counters per session (older databases have only these); whatever the model rows don't explain
//    is emitted once per session at started_at.
//  - messages: role user = prompt, assistant tool_calls (OpenAI shape) = tool calls; timestamps in unix seconds.
// parent_session_id links sub-agents (source "subagent") and the continuation sessions context compression rotates
// into; both count toward the root session. Compression copies the recent tail into the continuation, so prompts are
// deduped on root + timestamp + text and tool calls on their call id. Sub-agent and cron sessions yield no prompts.
import path from "node:path";
import fs from "node:fs";
import { HOME, exists, tryJSON, num, withSqlite } from "../util.js";

export const id = "hermes";
export const label = "Hermes Agent";

function homeDir() {
  if (process.env.HERMES_HOME) return process.env.HERMES_HOME;
  if (process.platform === "win32") return path.join(process.env.LOCALAPPDATA || path.join(HOME, "AppData", "Local"), "hermes");
  return path.join(HOME, ".hermes");
}

function databases() {
  const home = homeDir();
  const dbs = [path.join(home, "state.db")];
  try {
    for (const e of fs.readdirSync(path.join(home, "profiles"), { withFileTypes: true }))
      if (e.isDirectory()) dbs.push(path.join(home, "profiles", e.name, "state.db"));
  } catch {}
  return dbs.filter(exists);
}

const FIELDS = ["input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens"];
const NO_PROMPTS = new Set(["subagent", "cron"]);
// user-role messages hermes writes itself: "[System: ...]", "[IMPORTANT: ...]", "[Background process ...]", "[Cron delivery: ...]"
const SYNTHETIC = /^\[(System\b|SYSTEM\b|IMPORTANT:|Background process|Cron delivery|Subagent)/;

export async function collect(sink) {
  let files = 0;
  for (const db of databases()) files += (await withSqlite(db, (d) => readDb(d, sink))) || 0;
  return { files };
}

function emitUsage(sink, ts, model, s, t) {
  const [input, output, cacheRead, cacheWrite] = FIELDS.map((k) => Math.max(0, num(t[k])));
  if (!ts || input + output + cacheRead + cacheWrite <= 0) return;
  sink.usage({ source: id, ts, model, session: s.session, cwd: s.cwd, input, cacheRead, cacheWrite, output });
}

function promptText(content) {
  let text = typeof content === "string" ? content : "";
  if (text.startsWith("[{")) {       // multimodal turns are stored as a JSON content array
    const parts = tryJSON(text);
    if (Array.isArray(parts)) text = parts.filter((p) => p?.type === "text").map((p) => p.text).join("\n");
  }
  text = text.replace(/^\[Note: model was just switched[^\]]*\]\s*/, "").trim();
  return !text || text.startsWith("<") || SYNTHETIC.test(text) ? "" : text;
}

function readDb(db, sink) {
  const tables = new Set(db.prepare("select name from sqlite_master where type = 'table'").all().map((r) => r.name));
  if (!tables.has("sessions")) return 0;
  const colsOf = (t) => new Set(db.prepare(`pragma table_info(${t})`).all().map((c) => c.name));
  const sc = colsOf("sessions");
  const pick = (cols, c) => (cols.has(c) ? c : `NULL ${c}`);
  const rows = db.prepare(`select id, started_at, ${["source", "parent_session_id", "model", "cwd", ...FIELDS].map((c) => pick(sc, c)).join(", ")}
    from sessions`).all();
  const byId = new Map(rows.map((r) => [r.id, r]));
  const info = new Map();
  for (const r of rows) {
    let root = r, sub = r.source === "subagent", hops = 0;
    while (root.parent_session_id && byId.has(root.parent_session_id) && hops++ < 50) {
      root = byId.get(root.parent_session_id);
      sub ||= root.source === "subagent";
    }
    info.set(r.id, { session: root.id, cwd: r.cwd || root.cwd || null, model: r.model, prompts: !sub && !NO_PROMPTS.has(r.source) });
  }

  const modelled = new Map(); // session id -> summed model rows
  if (tables.has("session_model_usage")) {
    const mc = colsOf("session_model_usage");
    for (const u of db.prepare(`select session_id, model, ${FIELDS.join(", ")}, ${pick(mc, "first_seen")} from session_model_usage`).iterate()) {
      const s = info.get(u.session_id);
      if (!s) continue;
      let sum = modelled.get(u.session_id);
      if (!sum) modelled.set(u.session_id, (sum = Object.fromEntries(FIELDS.map((k) => [k, 0]))));
      for (const k of FIELDS) sum[k] += num(u[k]);
      emitUsage(sink, (num(u.first_seen) || num(byId.get(u.session_id).started_at)) * 1000, u.model || s.model, s, u);
    }
  }
  for (const r of rows) {
    const sum = modelled.get(r.id);
    emitUsage(sink, num(r.started_at) * 1000, r.model, info.get(r.id), Object.fromEntries(FIELDS.map((k) => [k, num(r[k]) - (sum ? sum[k] : 0)])));
  }

  if (tables.has("messages")) {
    const mc = colsOf("messages");
    const seenCall = new Set(), seenPrompt = new Set();
    for (const m of db.prepare(`select session_id, role, content, ${pick(mc, "tool_calls")}, timestamp, ${pick(mc, "_compressed_summary")}
        from messages where role in ('user', 'assistant') order by id`).iterate()) {
      const s = info.get(m.session_id), ts = num(m.timestamp) * 1000;
      if (!s || !ts) continue;
      if (m.role === "assistant") {
        const calls = tryJSON(m.tool_calls);
        if (!Array.isArray(calls)) continue;
        for (const c of calls) {
          const name = c?.function?.name || c?.name, call = c?.id || c?.call_id;
          if (!name || (call && seenCall.has(call))) continue;
          if (call) seenCall.add(call);
          sink.tool({ source: id, ts, name });
        }
      } else if (s.prompts && !m._compressed_summary) {
        const text = promptText(m.content), key = `${s.session}|${ts}|${text}`;
        if (!text || seenPrompt.has(key)) continue;
        seenPrompt.add(key);
        sink.prompt({ source: id, ts, session: s.session, cwd: s.cwd, text });
      }
    }
  }
  return rows.length;
}
