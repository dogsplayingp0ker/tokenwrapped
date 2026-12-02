// DeepSeek Harness (dsh, @deepseek-ai/dsh; CLI, web, desktop and SDK share one store).
//   $DSH_HOME/sessions (default ~/.dsh/sessions on every OS):
//   JSONL backend (default): --<cwd-key>--/<escaped session id>/session[.vN].jsonl[.zstd]
//     Each directory may keep several format generations; DSH reads only the highest vN. Files are zstd by default:
//     one frame for the header line, then one frame per append batch.
//     Line 1 is the header {type:"session", id, cwd, isSeeded, parentSession?, origin?, delegationDepth?}
//     (v0/v1 headers store the inherited prefix length as seedLength instead of isSeeded).
//     Events are {type, seq, time(ms), data}:
//       assistant/message   data.usage {inputTokens (uncached), cacheReadTokens, cacheWriteTokens, outputTokens
//                           (reasoningTokens included)}, data.message.source.model. The embedded data.stream repeats the
//                           same usage as a chunk, so only data.usage is read.
//       assistant/attempt   a failed or retried call; its stream may hold a usage chunk.
//       compaction/summary  data.usage, data.model for the summarizing call.
//       tool/call           data.name.
//       user/message        data.source.kind === "user" is typed by a person; runtime-context, subagent-settled and
//                           team messages use other kinds.
//   Forks copy the parent's events into the child file up to the last `session/end-seed` marker with
//   data.inherited: true; events up to that marker are skipped. Subagents are separate sessions with
//   origin "subagent" and parentSession; their brief is a kind:"user" message, so they never yield prompts.
//   SQLite backend (opt-in plugin): $DSH_HOME/sessions/.segments/sessions.sqlite, with derived tables llm_calls and
//     tool_calls keyed by (segment_id, seq), sessions.head_segment_id/inherited_count, and events rows whose data is
//     JSON (codec 0) or a zstd frame (codec 1). Idle sessions move their event payloads (codec 254) to
//     sessions.sqlite.cold/<archive>.jsonl.zst. A JSONL session that SQLite imported stays on disk unchanged, so SQLite
//     wins for every session id it holds.
// Title requests (session/title-llm-request) record no usage, so those small calls are not counted.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { HOME, walk, lines, tryJSON, num, withSqlite } from "../util.js";

export const id = "dsh";
export const label = "DeepSeek Harness";

const LOG = /^session(?:\.v([1-9]\d*))?\.jsonl(\.zstd)?$/;
const unzstd = zlib.zstdDecompressSync;

function root() {
  const env = process.env.DSH_HOME?.trim();
  return path.join(env || path.join(HOME, ".dsh"), "sessions");
}

/** Highest-generation log per session directory. */
function sessionLogs(dir) {
  const best = new Map();
  for (const file of walk(dir, (n) => LOG.test(n))) {
    if (file.includes(`${path.sep}.segments${path.sep}`)) continue;
    const [, v, z] = path.basename(file).match(LOG);
    const rank = num(+v) * 2 + (z ? 0 : 1); // same generation in both encodings: the raw file is cheaper
    const d = path.dirname(file);
    if (!best.has(d) || best.get(d).rank < rank) best.set(d, { file, rank, zstd: !!z });
  }
  return [...best.values()];
}

async function* events(file, zstd) {
  if (!zstd) { for await (const line of lines(file)) yield line; return; }
  const text = unzstd(fs.readFileSync(file)).toString("utf8");
  for (const line of text.split("\n")) if (line) yield line;
}

const isSubagent = (h) => h.origin === "subagent" || h.origin?.kind === "subagent" || num(h.delegationDepth) > 0;

function promptText(content) {
  const text = typeof content === "string" ? content
    : Array.isArray(content) ? content.filter((b) => b?.type === "text").map((b) => b.text).join(" ") : "";
  return text.trim();
}

/** Usage record from an event, or null. */
function usageOf(e) {
  const d = e.data;
  let u = null, model = null;
  if (e.type === "assistant/message") { u = d?.usage; model = d?.message?.source?.model; }
  else if (e.type === "compaction/summary") { u = d?.usage; model = d?.model; }
  else if (e.type === "assistant/attempt" && Array.isArray(d?.stream)) {
    for (const r of d.stream) if (r?.chunk?.type === "usage") u = r.chunk.usage;
  }
  if (!u || typeof u !== "object") return null;
  return { model, input: num(u.inputTokens), cacheRead: num(u.cacheReadTokens), cacheWrite: num(u.cacheWriteTokens), output: num(u.outputTokens) };
}

/** Reads one JSONL session; returns its header and records past the inherited prefix. */
async function readLog(file, zstd) {
  let header = null, cut = -1, model = null; // model of the latest request, for attempts that carry none
  const recs = [];
  for await (const line of events(file, zstd)) {
    const e = tryJSON(line);
    if (!e) continue;
    if (e.type === "session" && !header) {
      header = e;
      if (num(e.seedLength) > 0) cut = e.seedLength - 1;
      continue;
    }
    const ts = num(e.time), seq = num(e.seq);
    if (!ts) continue;
    if (e.type === "session/end-seed" && e.data?.inherited === true) { cut = Math.max(cut, seq); continue; }
    if (e.type === "request/context" && e.data?.model) model = e.data.model;
    const u = usageOf(e);
    if (u) recs.push({ k: "usage", seq, ts, ...u, model: u.model || model });
    else if (e.type === "tool/call" && e.data?.name) recs.push({ k: "tool", seq, ts, name: e.data.name });
    else if (e.type === "user/message" && e.data?.source?.kind === "user") {
      const text = promptText(e.data.content);
      if (text && !text.startsWith("<")) recs.push({ k: "prompt", seq, ts, text });
    }
  }
  return header && { header, recs: recs.filter((r) => r.seq > cut) };
}

function decodeRow(codec, data) {
  if (codec === 0) return tryJSON(data);
  if (codec === 1 && unzstd) { try { return tryJSON(unzstd(Buffer.from(data)).toString("utf8")); } catch {} }
  return null;
}

/** Sessions from the SQLite store: Map id -> { header, recs }. */
async function readSqlite(dir) {
  const file = path.join(dir, ".segments", "sessions.sqlite");
  if (!fs.existsSync(file)) return new Map();
  const out = await withSqlite(file, (db) => {
    const sessions = new Map(), bySegment = new Map();
    for (const s of db.prepare("select session_id, header, head_segment_id, inherited_count from sessions").all()) {
      const header = tryJSON(s.header);
      if (!header) continue;
      const v = { header, recs: [], cut: num(s.inherited_count) };
      sessions.set(s.session_id, v);
      bySegment.set(s.head_segment_id, v);
    }
    const add = (segment, seq, rec) => {
      const s = bySegment.get(segment);
      if (s && seq >= s.cut) s.recs.push({ seq, ...rec });
    };
    for (const r of db.prepare(`select segment_id, seq, time, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens
      from llm_calls`).all()) {
      add(r.segment_id, r.seq, { k: "usage", ts: r.time, model: r.model, input: num(r.input_tokens),
        cacheRead: num(r.cache_read_tokens), cacheWrite: num(r.cache_write_tokens), output: num(r.output_tokens) });
    }
    for (const r of db.prepare("select segment_id, seq, time, tool from tool_calls").all()) add(r.segment_id, r.seq, { k: "tool", ts: r.time, name: r.tool });
    const cold = new Map();
    for (const r of db.prepare("select segment_id, seq, time, codec, data from events where type = 'user/message'").all()) {
      if (r.codec === 254) { cold.set(r.segment_id, true); continue; }
      const d = decodeRow(r.codec, r.data);
      if (d?.source?.kind === "user") add(r.segment_id, r.seq, { k: "prompt", ts: r.time, text: promptText(d.content) });
    }
    if (cold.size && unzstd) {
      const archives = path.join(dir, ".segments", "sessions.sqlite.cold");
      for (const r of db.prepare("select segment_id, archive from cold_segments").all()) {
        if (!cold.has(r.segment_id)) continue;
        try {
          const text = unzstd(fs.readFileSync(path.join(archives, `${r.archive}.jsonl.zst`))).toString("utf8");
          for (const line of text.split("\n").slice(1)) {
            const e = tryJSON(line);
            if (e?.type === "user/message" && e.data?.source?.kind === "user") add(r.segment_id, num(e.seq), { k: "prompt", ts: num(e.time), text: promptText(e.data.content) });
          }
        } catch {}
      }
    }
    return sessions;
  });
  return out || new Map();
}

export async function collect(sink) {
  const dir = root();
  const sessions = await readSqlite(dir);
  const fromSqlite = sessions.size;
  let files = 0, skipped = 0;
  for (const { file, zstd } of sessionLogs(dir)) {
    if (zstd && !unzstd) { skipped++; continue; }
    let s;
    try { s = await readLog(file, zstd); } catch { continue; }
    files++;
    if (s && !sessions.has(s.header.id)) sessions.set(s.header.id, s);
  }

  // subagents count toward the session at the top of their parentSession chain
  const rootOf = (sid) => {
    for (let s = sessions.get(sid), seen = 0; s && isSubagent(s.header) && s.header.parentSession && seen < 64; seen++) {
      sid = s.header.parentSession;
      s = sessions.get(sid);
    }
    return sid;
  };
  for (const [sid, s] of sessions) {
    const sub = isSubagent(s.header);
    const session = sub ? rootOf(sid) : sid;
    const cwd = sessions.get(session)?.header.cwd || s.header.cwd || null;
    for (const r of s.recs) {
      if (!r.ts) continue;
      if (r.k === "usage") {
        sink.usage({ source: id, ts: r.ts, model: r.model, session, cwd, input: r.input, cacheRead: r.cacheRead, cacheWrite: r.cacheWrite, output: r.output });
      } else if (r.k === "tool") sink.tool({ source: id, ts: r.ts, name: r.name });
      else if (!sub && r.text && !r.text.startsWith("<")) sink.prompt({ source: id, ts: r.ts, session, cwd, text: r.text });
    }
  }
  const out = { files: files + fromSqlite };
  if (skipped) out.note = `${skipped} compressed session log${skipped === 1 ? "" : "s"} skipped: needs Node ≥ 22.15 for zstd`;
  return out;
}
