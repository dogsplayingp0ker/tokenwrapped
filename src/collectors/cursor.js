// Cursor: globalStorage/state.vscdb (SQLite) -> cursorDiskKV
//   composerData:<composerId>             { createdAt, modelConfig.modelName }
//   bubbleId:<composerId>:<bubbleId>      { type: 1 user | 2 assistant, text, tokenCount, createdAt? }
// The live DB is held open by Cursor, so we read a temporary copy.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HOME, exists, tryJSON, num } from "../util.js";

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

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tokenwrapped-"));
  const copy = path.join(tmp, "state.vscdb");
  try {
    fs.copyFileSync(src, copy);
    for (const ext of ["-wal", "-shm"]) if (exists(src + ext)) fs.copyFileSync(src + ext, copy + ext);
    const db = new DatabaseSync(copy, { readOnly: true });
    const composers = new Map();
    for (const row of db.prepare("select key, value from cursorDiskKV where key like 'composerData:%'").all()) {
      const j = tryJSON(row.value);
      if (!j) continue;
      composers.set(row.key.slice("composerData:".length), { createdAt: num(j.createdAt), model: j.modelConfig?.modelName });
    }
    for (const row of db.prepare("select key, value from cursorDiskKV where key like 'bubbleId:%'").all()) {
      const [, composerId] = row.key.split(":");
      const b = tryJSON(row.value);
      if (!b) continue;
      const c = composers.get(composerId) || {};
      const ts = Date.parse(b.createdAt) || num(b.createdAt) || c.createdAt;
      if (!ts) continue;
      if (b.type === 1 && typeof b.text === "string" && b.text.trim()) {
        sink.prompt({ source: id, ts, session: composerId, cwd: null, text: b.text.trim() });
      }
      if (b.tokenCount && (b.tokenCount.inputTokens || b.tokenCount.outputTokens)) {
        sink.usage({
          source: id, ts, model: c.model === "default" ? "cursor-auto" : c.model || "cursor-auto", session: composerId, cwd: null,
          input: num(b.tokenCount.inputTokens), cacheRead: 0, cacheWrite: 0, output: num(b.tokenCount.outputTokens),
        });
      }
      if (b.toolFormerData?.name) sink.tool({ source: id, ts, name: b.toolFormerData.name });
    }
    db.close();
    return { files: 1 };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
