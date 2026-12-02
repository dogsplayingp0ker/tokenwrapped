// OpenClaw (formerly Clawdbot / Moltbot). Transcripts are pi-mono session entries, the same lines omp/pi write:
// {type:"session", id, cwd} header, then {type:"message", id, timestamp, message:{role, content, model, usage}}.
// usage.input excludes cache; usage.cacheRead / cacheWrite / output as in pi. Verified live against OpenClaw 2026.12.1.
// State dir: $OPENCLAW_STATE_DIR, else ~/.openclaw, ~/.openclaw-<profile>, legacy ~/.clawdbot / ~/.moltbot. Per agent:
//  - agents/<agent>/agent/openclaw-agent.sqlite (current versions):
//      transcript_events: one entry per row, event_json or zstd-compressed event_zstd (both empty once cold-archived);
//      session_transcript_cold_archives (+ _chunks): zstd JSONL of {kind:"event", row:{event_json}} records, embedded
//        or in sessions/cold/<name>;
//      session_transcript_archives: reset / deleted transcripts, JSONL (identity or zstd);
//      session_windows / session_nodes: session id -> session key, spawned_by / parent key, created_via.
//  - agents/<agent>/sessions/: <id>.jsonl (pre-SQLite versions, with sessions.json mapping key -> {sessionId, spawnedBy})
//    and <id>.jsonl.{reset,deleted}.<time>[.<generation>][.zst] archives, also published from the DB.
// The same entry can appear in several of these, so usage, tools and prompts are deduped on entry id + timestamp.
// Sub-agent sessions (spawned_by, ":subagent:" keys) count toward their root session and never yield prompts;
// neither do cron sessions. User messages carry provenance.kind; only external_user (or none) counts as a prompt.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { HOME, exists, lines, tryJSON, num, withSqlite } from "../util.js";
import { contentText } from "./omp.js";

export const id = "openclaw";
export const label = "OpenClaw";

function stateDirs() {
  if (process.env.OPENCLAW_STATE_DIR) return [process.env.OPENCLAW_STATE_DIR];
  let names = [];
  try { names = fs.readdirSync(HOME); } catch {}
  return names.filter((n) => /^\.openclaw(-[\w.-]+)?$|^\.(clawdbot|moltbot)$/.test(n)).map((n) => path.join(HOME, n));
}

const listDirs = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name)); } catch { return []; } };
// node:zlib gained zstd in Node 22.15; on older runtimes compressed payloads are skipped
const unzstd = (buf) => { try { return zlib.zstdDecompressSync ? zlib.zstdDecompressSync(buf).toString("utf8") : null; } catch { return null; } };
// <id>.jsonl, minus trajectory and compaction-checkpoint side files; reset/deleted archives, optionally .zst
const TRANSCRIPT = /^(.+?)\.jsonl(?:\.(?:reset|deleted)\.\d{4}-\d\d-\d\dT[\d-]+(?:\.\d{3})?Z(?:\.[0-9a-f]{32})?(?:\.zst)?)?$/;
const SIDE_FILE = /\.trajectory\.jsonl$|\.checkpoint\.[0-9a-f-]{36}\.jsonl$/i;
const SYNTHETIC = /^(Read HEARTBEAT\.md|Follow the heartbeat monitor|\[Subagent (Context|Task)\])/;

export async function collect(sink) {
  const seen = new Set(), seenPrompt = new Set();
  let files = 0;
  for (const state of stateDirs()) {
    for (const agentDir of listDirs(path.join(state, "agents"))) {
      const ctx = context(sink, seen, seenPrompt);
      const sessionsDir = path.join(agentDir, "sessions");
      const store = tryJSON(readText(path.join(sessionsDir, "sessions.json")));
      for (const [key, e] of Object.entries(store && typeof store === "object" ? store : {})) {
        if (e?.sessionId) ctx.node(key, e.sessionId, e.spawnedBy || e.parentSessionKey, null);
      }
      const db = path.join(agentDir, "agent", "openclaw-agent.sqlite");
      if (exists(db)) files += (await withSqlite(db, (d) => readDb(d, ctx, sessionsDir))) || 0;
      let names = [];
      try { names = fs.readdirSync(sessionsDir); } catch {}
      for (const n of names) {
        const m = TRANSCRIPT.exec(n);
        if (!m || SIDE_FILE.test(n)) continue;
        files++;
        const file = path.join(sessionsDir, n);
        if (n.endsWith(".zst")) {
          const text = unzstd(fs.readFileSync(file));
          if (text) for (const line of text.split("\n")) ctx.entry(m[1], tryJSON(line));
        } else {
          for await (const line of lines(file)) ctx.entry(m[1], tryJSON(line));
        }
      }
    }
  }
  return { files };
}

function readText(file) {
  try { return fs.readFileSync(file, "utf8"); } catch { return null; }
}

/** Per-agent session graph plus the entry handler. */
function context(sink, seen, seenPrompt) {
  const keyOf = new Map(), parentOf = new Map(), currentOf = new Map(), cron = new Set(), cwdOf = new Map();
  const roots = new Map();
  const rootOf = (sid) => {
    let r = roots.get(sid);
    if (r) return r;
    const key = keyOf.get(sid);
    let k = key, hops = 0;
    while (k && parentOf.get(k) && hops++ < 50) k = parentOf.get(k);
    const child = k !== key || /:subagent:/.test(key || "");
    r = { session: child ? currentOf.get(k) || k : sid, prompts: !child && !cron.has(key) && !/:cron:/.test(key || "") };
    roots.set(sid, r);
    return r;
  };
  return {
    node(key, sid, parent, createdVia) {
      if (sid && !keyOf.has(sid)) keyOf.set(sid, key);
      if (sid && !currentOf.has(key)) currentOf.set(key, sid);
      if (parent && parent !== key) parentOf.set(key, parent);
      if (createdVia === "cron") cron.add(key);
    },
    entry(sid, d) {
      if (!d || typeof d !== "object") return;
      if (d.type === "session") { if (d.cwd && !cwdOf.has(sid)) cwdOf.set(sid, d.cwd); return; }
      const m = d.message;
      if (d.type !== "message" || !m) return;
      const ts = Date.parse(d.timestamp) || num(m.timestamp);
      if (!ts) return;
      const key = `${d.id}|${d.timestamp}`;
      const r = rootOf(sid), cwd = cwdOf.get(sid) || cwdOf.get(r.session) || null;
      if (m.role === "assistant") {
        if (seen.has(key)) return;
        seen.add(key);
        const u = m.usage;
        if (u && num(u.input) + num(u.output) + num(u.cacheRead) + num(u.cacheWrite) > 0) {
          sink.usage({ source: id, ts, model: m.model, session: r.session, cwd,
            input: num(u.input), cacheRead: num(u.cacheRead), cacheWrite: num(u.cacheWrite), output: num(u.output) });
        }
        for (const b of Array.isArray(m.content) ? m.content : []) {
          if (b?.type !== "toolCall" || !b.name) continue;
          // deferred tools run through dispatch_action {id: "<tool>"}; count the tool that actually ran
          const inner = b.name === "dispatch_action" && typeof b.arguments?.id === "string" ? b.arguments.id.split(":").pop() : null;
          sink.tool({ source: id, ts, name: inner || b.name });
        }
      } else if (m.role === "user" && r.prompts) {
        if (seenPrompt.has(key)) return;
        seenPrompt.add(key);
        const kind = m.provenance?.kind ?? m.__openclaw?.provenance?.kind;
        if (kind && kind !== "external_user") return;
        const text = contentText(m.content, "\n").trim();
        if (!text || text.startsWith("<") || SYNTHETIC.test(text)) return;
        sink.prompt({ source: id, ts, session: r.session, cwd, text });
      }
    },
  };
}

function readDb(db, ctx, sessionsDir) {
  const tables = new Set(db.prepare("select name from sqlite_master where type = 'table'").all().map((r) => r.name));
  const cols = (t) => new Set(db.prepare(`pragma table_info(${t})`).all().map((c) => c.name));
  const pick = (c, name) => (c.has(name) ? name : `NULL ${name}`);
  if (tables.has("session_nodes")) {
    const c = cols("session_nodes");
    for (const r of db.prepare(`select session_key, current_session_id, ${pick(c, "spawned_by")}, ${pick(c, "parent_session_key")},
        ${pick(c, "created_via")} from session_nodes`).iterate())
      ctx.node(r.session_key, r.current_session_id, r.spawned_by || r.parent_session_key, r.created_via);
  }
  if (tables.has("session_windows")) {
    const c = cols("session_windows");
    for (const r of db.prepare(`select session_id, session_key, ${pick(c, "spawned_by")}, ${pick(c, "parent_session_key")} from session_windows`).iterate())
      ctx.node(r.session_key, r.session_id, r.spawned_by || r.parent_session_key, null);
  }
  const jsonl = (sid, text) => { for (const line of text.split("\n")) ctx.entry(sid, tryJSON(line)); };
  let sessions = 0;
  if (tables.has("transcript_events")) {
    const c = cols("transcript_events");
    const filter = c.has("navigation_type") ? "where navigation_type is null or navigation_type in ('session', 'message')" : "";
    let last = null;
    for (const r of db.prepare(`select session_id, event_json, ${pick(c, "event_zstd")} from transcript_events ${filter} order by session_id, seq`).iterate()) {
      if (r.session_id !== last) { sessions++; last = r.session_id; }
      const text = r.event_json ?? (r.event_zstd ? unzstd(r.event_zstd) : null);
      if (text) ctx.entry(r.session_id, tryJSON(text));
    }
  }
  if (tables.has("session_transcript_cold_archives")) {
    const chunks = tables.has("session_transcript_cold_archive_chunks")
      ? db.prepare("select archive_name, archive_blob from session_transcript_cold_archive_chunks where session_id = ? order by chunk_index") : null;
    for (const a of db.prepare("select session_id, archive_name, archive_blob from session_transcript_cold_archives").all()) {
      const parts = chunks?.all(a.session_id);
      for (const p of parts?.length ? parts : [a]) {
        const raw = p.archive_blob ?? readFile(path.join(sessionsDir, "cold", p.archive_name));
        const text = raw && unzstd(raw);
        if (!text) continue;
        for (const line of text.split("\n")) {
          const rec = tryJSON(line);
          if (rec?.kind === "event" && typeof rec.row?.event_json === "string") ctx.entry(a.session_id, tryJSON(rec.row.event_json));
        }
      }
    }
  }
  if (tables.has("session_transcript_archives")) {
    for (const a of db.prepare("select session_id, session_key, encoding, archive_blob from session_transcript_archives").iterate()) {
      ctx.node(a.session_key, a.session_id, null, null);
      const text = a.encoding === "zstd" ? unzstd(a.archive_blob) : Buffer.from(a.archive_blob).toString("utf8");
      if (text) { sessions++; jsonl(a.session_id, text); }
    }
  }
  return sessions;
}

function readFile(file) {
  try { return fs.readFileSync(file); } catch { return null; }
}
