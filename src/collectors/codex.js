// OpenAI Codex: two sources, merged without double counting.
//  1. ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl (+ archived_sessions) — per message, exact.
//     token_count events carry a cumulative total; we attribute the delta between events to each event's timestamp.
//  2. ~/.codex/state_<n>.sqlite, table `threads` — one row per conversation, kept long after Codex deletes the
//     rollout file. `tokens_used` equals the rollout's total_token_usage.total_tokens (input incl. cached + output),
//     verified 76/76 on real data. Used only for conversations whose rollout file is gone; dated by created_at.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HOME, walk, lines, tryJSON, num } from "../util.js";

export const id = "codex";
export const label = "Codex";

export async function collect(sink) {
  const base = process.env.CODEX_HOME || path.join(HOME, ".codex");
  const files = ["sessions", "archived_sessions"].flatMap((d) => walk(path.join(base, d), (n) => n.endsWith(".jsonl")));
  const parsed = new Set();             // rollout paths + session ids we read in full
  for (const file of files) {
    let session = path.basename(file, ".jsonl"), cwd = null, model = null;
    let prev = { input: 0, cached: 0, output: 0 };
    const userEvents = [], userItems = [];
    for await (const line of lines(file)) {
      const d = tryJSON(line);
      if (!d) continue;
      const p = d.payload || {};
      const ts = Date.parse(d.timestamp || p.timestamp);
      if (d.type === "session_meta") { session = p.id || session; cwd = p.cwd || cwd; continue; }
      if (d.type === "turn_context") { model = p.model || model; cwd = p.cwd || cwd; continue; }
      if (!ts) continue;
      if (d.type === "event_msg" && p.type === "token_count" && p.info?.total_token_usage) {
        const t = p.info.total_token_usage;
        const cur = { input: num(t.input_tokens), cached: num(t.cached_input_tokens), output: num(t.output_tokens) };
        const dIn = cur.input - prev.input, dCached = cur.cached - prev.cached, dOut = cur.output - prev.output;
        if (dIn > 0 || dOut > 0) {
          sink.usage({
            source: id, ts, model, session, cwd,
            input: Math.max(0, dIn - Math.max(0, dCached)), cacheRead: Math.max(0, dCached), cacheWrite: 0, output: Math.max(0, dOut),
          });
        }
        if (cur.input >= prev.input) prev = cur;
      } else if (d.type === "event_msg" && p.type === "user_message" && typeof p.message === "string") {
        userEvents.push({ ts, text: p.message });
      } else if (d.type === "response_item") {
        if (["function_call", "custom_tool_call", "local_shell_call"].includes(p.type)) {
          sink.tool({ source: id, ts, name: p.name || (p.type === "local_shell_call" ? "shell" : "tool") });
        } else if (p.type === "message" && p.role === "user" && Array.isArray(p.content)) {
          const text = p.content.filter((c) => c?.type === "input_text").map((c) => c.text).join(" ").trim();
          if (text && !text.startsWith("<")) userItems.push({ ts, text });
        }
      }
    }
    for (const u of userEvents.length ? userEvents : userItems) sink.prompt({ source: id, ts: u.ts, session, cwd, text: u.text });
    parsed.add(path.resolve(file)); parsed.add(session);
  }

  const fromIndex = await threadsBackfill(base, parsed, sink);
  return { files: files.length, backfilledSessions: fromIndex };
}

/** Conversations Codex still lists but whose rollout file was deleted. */
async function threadsBackfill(base, parsed, sink) {
  let DatabaseSync;
  try { ({ DatabaseSync } = await import("node:sqlite")); } catch { return 0; }
  let names;
  try { names = fs.readdirSync(base).filter((n) => /^state_\d+\.sqlite$/.test(n)); } catch { return 0; }
  if (!names.length) return 0;
  const newest = names.sort((a, b) => +b.match(/\d+/)[0] - +a.match(/\d+/)[0])[0];
  const src = path.join(base, newest);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tokenwrapped-cx-"));
  let count = 0;
  try {
    const copy = path.join(tmp, "s.db");
    fs.copyFileSync(src, copy);
    for (const e of ["-wal", "-shm"]) if (fs.existsSync(src + e)) fs.copyFileSync(src + e, copy + e);
    const db = new DatabaseSync(copy, { readOnly: true });
    const cols = new Set(db.prepare("pragma table_info(threads)").all().map((c) => c.name));
    if (!cols.has("tokens_used") || !cols.has("created_at")) { db.close(); return 0; }
    const pick = (c) => (cols.has(c) ? c : "NULL");
    const rows = db.prepare(`select id, ${pick("rollout_path")} rollout_path, tokens_used, ${pick("model")} model, ${pick("cwd")} cwd,
      created_at, ${pick("created_at_ms")} created_at_ms, ${pick("first_user_message")} first_user_message from threads`).all();
    db.close();
    for (const t of rows) {
      if (parsed.has(t.id) || (t.rollout_path && parsed.has(path.resolve(t.rollout_path)))) continue;
      const tokens = num(t.tokens_used);
      const ts = num(t.created_at_ms) || num(t.created_at) * 1000;
      if (!ts) continue;
      if (tokens > 0) {
        sink.usage({ source: id, ts, model: t.model, session: t.id, cwd: t.cwd, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, unsplit: tokens });
        count++;
      }
      const text = typeof t.first_user_message === "string" ? t.first_user_message.trim() : "";
      if (text && !text.startsWith("<")) sink.prompt({ source: id, ts, session: t.id, cwd: t.cwd, text });
    }
  } catch {} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  return count;
}
