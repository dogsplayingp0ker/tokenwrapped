// Claude Code: ~/.claude/projects/<project>/<session>.jsonl (+ subagents/*.jsonl)
// Each assistant line carries message.usage; streamed blocks repeat the same message.id, so we dedupe on it.
import fs from "node:fs";
import path from "node:path";
import { HOME, walk, lines, tryJSON, num, exists, dayKey } from "../util.js";

export const id = "claude-code";
export const label = "Claude Code";

function roots() {
  const dirs = [];
  if (process.env.CLAUDE_CONFIG_DIR) dirs.push(path.join(process.env.CLAUDE_CONFIG_DIR, "projects"));
  dirs.push(path.join(HOME, ".claude", "projects"), path.join(HOME, ".config", "claude", "projects"));
  return [...new Set(dirs)];
}

export async function collect(sink) {
  const files = roots().flatMap((r) => walk(r, (n) => n.endsWith(".jsonl")));
  const seenMsg = new Set();
  const seenTool = new Set();
  const seenSessions = new Set();
  const seenDays = new Set();
  for (const file of files) {
    for await (const line of lines(file)) {
      const isAsst = line.includes('"type":"assistant"');
      const isUser = !isAsst && line.includes('"type":"user"');
      if (!isAsst && !isUser) continue;
      const d = tryJSON(line);
      if (!d) continue;
      const ts = Date.parse(d.timestamp);
      if (!ts) continue;
      const m = d.message || {};

      if (isAsst && m.usage) {
        if (m.model === "<synthetic>") continue;
        const key = m.id || d.requestId || d.uuid;
        if (!seenMsg.has(key)) {
          seenMsg.add(key);
          const u = m.usage;
          sink.usage({
            source: id, ts, model: m.model, session: d.sessionId, cwd: d.cwd,
            input: num(u.input_tokens), cacheRead: num(u.cache_read_input_tokens),
            cacheWrite: num(u.cache_creation_input_tokens), output: num(u.output_tokens),
          });
        }
        if (Array.isArray(m.content)) {
          for (const b of m.content) {
            if (b?.type === "tool_use" && b.name && !seenTool.has(b.id)) {
              seenTool.add(b.id);
              sink.tool({ source: id, ts, name: b.name });
            }
          }
        }
      } else if (isUser && !d.isMeta && !d.isSidechain && !d.toolUseResult) {
        let text = typeof m.content === "string" ? m.content
          : Array.isArray(m.content) && !m.content.some((b) => b?.type === "tool_result")
            ? m.content.filter((b) => b?.type === "text").map((b) => b.text).join(" ") : "";
        text = text.trim();
        if (!text || text.startsWith("<") || text.startsWith("Caveat:") || text.startsWith("[Request interrupted")) continue;
        sink.prompt({ source: id, ts, session: d.sessionId, cwd: d.cwd, text });
        seenSessions.add(d.sessionId);
      }
      if (isAsst) seenDays.add(dayKey(ts));
    }
  }

  // Claude Code deletes transcripts after `cleanupPeriodDays` (default 30). Two smaller files live longer:
  const base = path.dirname(roots().find((r) => exists(r)) || path.join(HOME, ".claude", "projects"));
  // 1) history.jsonl — every prompt you typed (text, time, project). Backfills prompts for deleted sessions.
  const hist = path.join(base, "history.jsonl");
  let backfilledPrompts = 0, backfilledDays = 0;
  if (exists(hist)) {
    for await (const line of lines(hist)) {
      const h = tryJSON(line);
      if (!h?.timestamp || !h.display || seenSessions.has(h.sessionId)) continue;
      if (h.display.startsWith("/")) continue;
      sink.prompt({ source: id, ts: h.timestamp, session: h.sessionId || `hist-${dayKey(h.timestamp)}`, cwd: h.project, text: h.display });
      backfilledPrompts++;
    }
  }
  // 2) stats-cache.json — per-day tokens by model. Backfills token totals for days whose transcripts are gone.
  const cache = tryJSON(exists(path.join(base, "stats-cache.json")) ? fs.readFileSync(path.join(base, "stats-cache.json"), "utf8") : "null");
  for (const day of cache?.dailyModelTokens || []) {
    if (!day?.date || seenDays.has(day.date)) continue;
    const ts = new Date(day.date + "T12:00:00").getTime();
    for (const [model, tokens] of Object.entries(day.tokensByModel || {})) {
      sink.usage({ source: id, ts, model, session: null, cwd: null, input: num(tokens), cacheRead: 0, cacheWrite: 0, output: 0, estimated: true });
    }
    backfilledDays++;
  }
  return { files: files.length, backfilledPrompts, backfilledDays };
}
