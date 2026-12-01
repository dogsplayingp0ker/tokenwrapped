// Gemini CLI:   ~/.gemini/tmp/<projectHash>/chats/session-*.json   (messages[] with tokens + model)
// Antigravity:  ~/.gemini/antigravity-cli/conversations/<id>.db   (SQLite; step payloads are protobuf)
//   Token counts inside Antigravity's protobuf aren't decoded yet, so we record sessions + steps only.
import fs from "node:fs";
import path from "node:path";
import { HOME, walk, tryJSON, num } from "../util.js";

export const id = "gemini";
export const label = "Gemini / Antigravity";

export async function collect(sink) {
  let files = 0;

  // --- Gemini CLI
  for (const file of walk(path.join(HOME, ".gemini", "tmp"), (n) => n.startsWith("session-") && n.endsWith(".json"))) {
    files++;
    const j = tryJSON(fs.readFileSync(file, "utf8"));
    if (!j || !Array.isArray(j.messages)) continue;
    const session = j.sessionId || path.basename(file);
    for (const m of j.messages) {
      const ts = Date.parse(m.timestamp) || Date.parse(j.startTime);
      if (!ts) continue;
      if (m.type === "user" && typeof m.content === "string") sink.prompt({ source: "gemini-cli", ts, session, cwd: null, text: m.content });
      if (m.tokens) {
        const t = m.tokens;
        sink.usage({
          source: "gemini-cli", ts, model: m.model || "gemini", session, cwd: null,
          input: Math.max(0, num(t.input) - num(t.cached)), cacheRead: num(t.cached), cacheWrite: 0,
          output: num(t.output) + num(t.thoughts),
        });
      }
      for (const tc of m.toolCalls || []) if (tc?.name) sink.tool({ source: "gemini-cli", ts, name: tc.name });
    }
  }

  // --- Antigravity (sessions only)
  const agDirs = [path.join(HOME, ".gemini", "antigravity-cli", "conversations"), path.join(HOME, ".gemini", "antigravity", "conversations")];
  let DatabaseSync = null;
  try { ({ DatabaseSync } = await import("node:sqlite")); } catch {}
  for (const dir of agDirs) {
    for (const file of walk(dir, (n) => n.endsWith(".db") || n.endsWith(".pb"))) {
      files++;
      const st = fs.statSync(file);
      const ts = st.birthtimeMs || st.mtimeMs;
      let steps = 0;
      if (DatabaseSync && file.endsWith(".db")) {
        try {
          const db = new DatabaseSync(file, { readOnly: true });
          steps = db.prepare("select count(*) n from steps").get().n;
          db.close();
        } catch {}
      }
      sink.session({ source: "antigravity", ts, session: path.basename(file), steps });
    }
  }
  return { files };
}
