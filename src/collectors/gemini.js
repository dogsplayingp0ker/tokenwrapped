// Gemini CLI:  ~/.gemini/tmp/<projectHash>/chats/
//   current:   session-<time>-<id>.jsonl, append-only. Line 1 is metadata ({sessionId, startTime, ...});
//              then full message records (same `id` again = replacement, e.g. once tokens arrive),
//              {"$set": {...}} (may carry a full `messages` array), {"$rewindTo": id}, {"$patch": {...}}.
//              Subagent sessions live one folder deeper, named after the parent session id.
//   legacy:    session-*.json, one object with `messages`.
//   tokens:    { input: promptTokenCount (includes cached), output, cached, thoughts, tool, total }
// Antigravity: ~/.gemini/antigravity-cli/conversations/<id>.db (SQLite, protobuf blobs, no published schema).
//   Decoded by structure (best effort, verified against real files):
//   - model table in executor_metadata / gen_metadata: { 1: modelId, 28: "gemini-4-neon-high" }
//   - each model-reply step's metadata: /1 = timestamp {1: seconds}, /9 = usage
//     { 1: modelId, 2: new input tokens, 3: output tokens, 5: cached input tokens, 9: thinking tokens }
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HOME, walk, tryJSON, num, lines } from "../util.js";

export const id = "gemini";
export const label = "Gemini / Antigravity";

/** Replays a .jsonl chat log into { sessionId, startTime, messages[] } the way Gemini CLI does. */
export async function replayJsonl(file) {
  let meta = {}, order = [], byId = new Map();
  for await (const line of lines(file)) {
    const r = tryJSON(line);
    if (!r || typeof r !== "object") continue;
    if (r.$set) {
      if (Array.isArray(r.$set.messages)) { order = []; byId = new Map(); for (const m of r.$set.messages) if (m?.id) { order.push(m.id); byId.set(m.id, m); } }
      const { messages, ...rest } = r.$set; Object.assign(meta, rest);
    } else if (r.$rewindTo) {
      const i = order.indexOf(r.$rewindTo);
      if (i >= 0) { for (const id of order.slice(i)) byId.delete(id); order = order.slice(0, i); }
    } else if (r.$patch) {
      const p = r.$patch;
      for (const id of p.removeIds || []) { byId.delete(id); order = order.filter((x) => x !== id); }
      if (Array.isArray(p.orderIds)) order = p.orderIds.filter((x) => byId.has(x));
      for (const u of p.updates || (p.id ? [p] : [])) { const m = byId.get(u.id); if (m && u.content !== undefined) m.content = u.content; }
    } else if (typeof r.id === "string") {
      if (!byId.has(r.id)) order.push(r.id);
      byId.set(r.id, r);                                  // later copy replaces the earlier one
    } else if (r.sessionId || r.startTime) {
      Object.assign(meta, r);
    }
  }
  return { ...meta, messages: order.map((id) => byId.get(id)).filter(Boolean) };
}

function textOf(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((p) => (typeof p === "string" ? p : p?.text || "")).join(" ");
  return content?.text || "";
}

export function emitConversation(sink, conv, fallbackId) {
  const session = conv.sessionId || fallbackId;
  for (const m of conv.messages || []) {
    const ts = Date.parse(m.timestamp) || Date.parse(conv.startTime);
    if (!ts) continue;
    if (m.type === "user") {
      const text = textOf(m.displayContent ?? m.content).trim();
      if (text && !text.startsWith("/")) sink.prompt({ source: "gemini-cli", ts, session, cwd: null, text });
    }
    if (m.tokens && typeof m.tokens === "object") {
      const t = m.tokens, cached = num(t.cached);
      sink.usage({
        source: "gemini-cli", ts, model: m.model || "gemini", session, cwd: null,
        input: Math.max(0, num(t.input) - cached) + num(t.tool), cacheRead: cached, cacheWrite: 0,
        output: num(t.output) + num(t.thoughts),
      });
    }
    for (const tc of m.toolCalls || []) if (tc?.name) sink.tool({ source: "gemini-cli", ts, name: tc.name });
  }
}

export async function collect(sink) {
  let files = 0;
  const base = process.env.GEMINI_CLI_HOME ? path.join(process.env.GEMINI_CLI_HOME, ".gemini") : path.join(HOME, ".gemini");

  // --- Gemini CLI (both formats). A legacy .json that was migrated also exists as .jsonl — prefer the .jsonl.
  const chatFiles = walk(path.join(base, "tmp"), (n) => /\.jsonl?$/.test(n)).filter((f) => f.split(path.sep).includes("chats"));
  const have = new Set(chatFiles);
  for (const file of chatFiles) {
    if (file.endsWith(".json") && have.has(file + "l")) continue;
    files++;
    try {
      const conv = file.endsWith(".jsonl") ? await replayJsonl(file) : tryJSON(fs.readFileSync(file, "utf8"));
      if (conv && Array.isArray(conv.messages)) emitConversation(sink, conv, path.basename(file));
    } catch {}
  }

  // --- Antigravity
  const agDirs = [path.join(base, "antigravity-cli", "conversations"), path.join(base, "antigravity", "conversations")];
  let DatabaseSync = null;
  try { ({ DatabaseSync } = await import("node:sqlite")); } catch {}
  for (const dir of agDirs) {
    for (const file of walk(dir, (n) => n.endsWith(".db") || n.endsWith(".pb"))) {
      files++;
      const st = fs.statSync(file);
      const ts = st.birthtimeMs || st.mtimeMs;
      let steps = 0;
      const session = path.basename(file);
      if (DatabaseSync && file.endsWith(".db")) {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tokenwrapped-ag-"));
        try {
          // read a copy: the live DB may be in WAL mode and held open by Antigravity
          const copy = path.join(tmp, "c.db");
          fs.copyFileSync(file, copy);
          for (const ext of ["-wal", "-shm"]) if (fs.existsSync(file + ext)) fs.copyFileSync(file + ext, copy + ext);
          const db = new DatabaseSync(copy, { readOnly: true });
          steps = db.prepare("select count(*) n from steps").get().n;
          for (const u of antigravityUsage(db)) sink.usage({ source: "antigravity", session, cwd: null, cacheWrite: 0, ...u, ts: u.ts || ts });
          db.close();
        } catch {} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
      }
      sink.session({ source: "antigravity", ts, session, steps });
    }
  }
  return { files };
}

// ---- minimal schema-less protobuf reader ----
function varint(b, i) { let r = 0, m = 1, x; do { x = b[i++]; r += (x & 127) * m; m *= 128; } while (x & 128 && i < b.length); return [r, i]; }
function pb(b, depth = 0) {
  const out = []; let i = 0;
  try {
    while (i < b.length) {
      let key; [key, i] = varint(b, i); const f = Math.floor(key / 8), wt = key % 8;
      if (!f || f > 5000) return null;
      if (wt === 0) { let v; [v, i] = varint(b, i); out.push({ f, v }); }
      else if (wt === 2) {
        let len; [len, i] = varint(b, i); if (i + len > b.length) return null;
        const sub = b.subarray(i, i + len); i += len;
        const str = Buffer.from(sub).toString("utf8");
        const printable = len > 0 && /^[\x20-\x7e]*$/.test(str);
        out.push({ f, s: printable ? str : null, k: !printable && depth < 12 ? pb(sub, depth + 1) : null });
      } else if (wt === 1) i += 8; else if (wt === 5) i += 4; else return null;
    }
  } catch { return null; }
  return out;
}
const field = (nodes, f) => nodes?.find((n) => n.f === f);
function eachNode(nodes, fn) { if (!nodes) return; fn(nodes); for (const n of nodes) if (n.k) eachNode(n.k, fn); }

export function antigravityUsage(db) {
  const models = new Map();
  for (const [t, c] of [["executor_metadata", "data"], ["gen_metadata", "data"]]) {
    for (const r of db.prepare(`select ${c} v from ${t}`).all()) {
      if (!r.v) continue;
      eachNode(pb(Buffer.from(r.v)), (nodes) => {
        const id = field(nodes, 1)?.v, name = field(nodes, 28)?.s;
        if (id && name && /^(gemini|claude|gpt|o\d)/i.test(name)) models.set(id, name);
      });
    }
  }
  const usage = [];
  for (const r of db.prepare("select metadata from steps where metadata is not null order by idx").all()) {
    const top = pb(Buffer.from(r.metadata));
    const u = field(top, 9)?.k, sec = field(field(top, 1)?.k, 1)?.v;
    if (!u) continue;
    const id = field(u, 1)?.v, input = field(u, 2)?.v || 0, output = field(u, 3)?.v || 0, cached = field(u, 5)?.v || 0, thinking = field(u, 9)?.v || 0;
    if (!input && !output) continue;
    usage.push({ ts: sec ? sec * 1000 : 0, model: models.get(id) || "antigravity", input, cacheRead: cached, output: output + thinking });
  }
  return usage;
}
