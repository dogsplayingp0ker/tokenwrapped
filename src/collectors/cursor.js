// Cursor: globalStorage/state.vscdb (SQLite) -> cursorDiskKV
//   composerData:<composerId>             { createdAt, modelConfig.modelName }
//   bubbleId:<composerId>:<bubbleId>      { type: 1 user | 2 assistant, text, tokenCount, createdAt? }
// The DB can be many GB (one user's was 13 GB), so we never load it whole: rows are streamed with iterate(), and SQLite
// pulls out only the few JSON fields we use, so the big message bodies never reach JS. We open the live DB read-only
// (SQLite allows readers while Cursor writes); only if that fails do we read a temporary copy, and only of a small DB.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HOME, exists, num } from "../util.js";

export const id = "cursor";
export const label = "Cursor";

function dbPath() {
  const candidates = [
    path.join(HOME, "Library/Application Support/Cursor/User/globalStorage/state.vscdb"),
    path.join(HOME, ".config/Cursor/User/globalStorage/state.vscdb"),
    path.join(process.env.APPDATA || "", "Cursor/User/globalStorage/state.vscdb"),
  ];
  return candidates.find(exists);
}

export async function collect(sink) {
  const src = dbPath();
  if (!src) return { files: 0 };
  let DatabaseSync;
  try { ({ DatabaseSync } = await import("node:sqlite")); } catch { return { files: 0, note: "node:sqlite unavailable (needs Node >= 22.13)" }; }

  let tmp = null;
  try {
    let db;
    try {
      db = new DatabaseSync(src, { readOnly: true });
      db.prepare("select count(*) from cursorDiskKV where key like 'composerData:%'").get();   // fails here if the file is locked
    } catch (e) {
      try { db?.close(); } catch {}
      if (fs.statSync(src).size > COPY_LIMIT) return { files: 0, note: `couldn't read Cursor's database (${String(e?.message || e).slice(0, 80)}); quit Cursor and run again` };
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tokenwrapped-"));
      const copy = path.join(tmp, "state.vscdb");
      fs.copyFileSync(src, copy);
      for (const ext of ["-wal", "-shm"]) if (exists(src + ext)) fs.copyFileSync(src + ext, copy + ext);
      db = new DatabaseSync(copy, { readOnly: true });
    }
    try { read(db, sink); } finally { db.close(); }
    return { files: 1 };
  } finally {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const COPY_LIMIT = 2 * 1024 ** 3;
// value is TEXT or BLOB depending on the Cursor version; json_valid guards rows that aren't JSON (json_extract would throw)
const V = "cast(value as text)";
const J = (p) => `case when json_valid(${V}) then json_extract(${V}, '${p}') end`;

export function read(db, sink) {
  const composers = new Map();
  const cq = db.prepare(`select substr(key, 14) as id, ${J("$.createdAt")} as createdAt, ${J("$.modelConfig.modelName")} as model
    from cursorDiskKV where key like 'composerData:%'`);
  for (const r of cq.iterate()) composers.set(r.id, { createdAt: num(r.createdAt), model: r.model });

  const bq = db.prepare(`select key, ${J("$.type")} as type, ${J("$.createdAt")} as createdAt,
      case when ${J("$.type")} = 1 then substr(${J("$.text")}, 1, 4000) end as text,
      ${J("$.tokenCount.inputTokens")} as inTok, ${J("$.tokenCount.outputTokens")} as outTok, ${J("$.toolFormerData.name")} as tool
    from cursorDiskKV where key like 'bubbleId:%'`);
  for (const b of bq.iterate()) {
    const composerId = b.key.split(":")[1];
    const c = composers.get(composerId) || {};
    const ts = Date.parse(b.createdAt) || num(b.createdAt) || c.createdAt;
    if (!ts) continue;
    if (b.type === 1 && typeof b.text === "string" && b.text.trim()) {
      sink.prompt({ source: id, ts, session: composerId, cwd: null, text: b.text.trim() });
    }
    if (b.inTok || b.outTok) {
      sink.usage({
        source: id, ts, model: c.model === "default" ? "cursor-auto" : c.model || "cursor-auto", session: composerId, cwd: null,
        input: num(b.inTok), cacheRead: 0, cacheWrite: 0, output: num(b.outTok),
      });
    }
    if (b.tool) sink.tool({ source: id, ts, name: b.tool });
  }
  // node:sqlite's iterator doesn't keep its statement alive: if cq/bq become unreachable mid-loop, GC finalizes the
  // statement and the next row throws "statement has been finalized" (seen ~48k rows into a 722k-row DB).
  // Using them after the loop keeps them reachable until it ends.
  return [cq, bq].length;
}
