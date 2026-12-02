// Claude Code: ~/.claude/projects/<project>/<session>.jsonl (+ <session>/subagents/*.jsonl)
// OpenClaude (Claude Code fork, any provider): the same files under ~/.openclaude (OPENCLAUDE_CONFIG_DIR).
// Each assistant line carries message.usage; streamed blocks repeat the same message.id, so we dedupe on it.
// Older builds (OpenClaude 0.32 included) write partial output_tokens on the first block of a streamed
// message, so consecutive repeats keep the latest usage.
import fs from "node:fs";
import path from "node:path";
import { HOME, walk, lines, tryJSON, num, exists, dayKey } from "../util.js";

export const id = "claude-code";
export const label = "Claude Code";

/** Collector for a Claude Code-format home. `roots()` lists <home>/projects dirs, highest priority first;
 *  `fallback` is the default one, where history.jsonl / stats-cache.json are looked for when no root exists. */
export function claudeLike({ id, roots, fallback }) {
  return async function collect(sink) {
    const files = roots().flatMap((r) => walk(r, (n) => n.endsWith(".jsonl")));
    const seenMsg = new Set();
    const seenTool = new Set();
    const seenSessions = new Set();
    const seenDays = new Set();
    for (const file of files) {
      let pending = null; // usage of the message being streamed; emitted once its blocks end
      const flush = () => { if (pending) sink.usage(pending.e); pending = null; };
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
          const u = m.usage;
          const tokens = { input: num(u.input_tokens), cacheRead: num(u.cache_read_input_tokens), cacheWrite: num(u.cache_creation_input_tokens), output: num(u.output_tokens) };
          if (pending?.key === key) Object.assign(pending.e, tokens);
          else if (!seenMsg.has(key)) {
            flush();
            seenMsg.add(key);
            pending = { key, e: { source: id, ts, model: m.model, session: d.sessionId, cwd: d.cwd, ...tokens } };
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
      flush();
    }

    // Transcripts are deleted after `cleanupPeriodDays` (default 30). Two smaller files live longer:
    const projects = roots().find((r) => exists(r)) || fallback;
    const base = path.dirname(projects);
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
  };
}

export const collect = claudeLike({
  id,
  fallback: path.join(HOME, ".claude", "projects"),
  roots: () => {
    const dirs = [];
    if (process.env.CLAUDE_CONFIG_DIR) dirs.push(path.join(process.env.CLAUDE_CONFIG_DIR, "projects"));
    dirs.push(path.join(HOME, ".claude", "projects"), path.join(HOME, ".config", "claude", "projects"));
    return [...new Set(dirs)];
  },
});

// OpenClaude reads only OPENCLAUDE_CONFIG_DIR (not CLAUDE_CONFIG_DIR) and defaults to ~/.openclaude on every OS.
export const openclaude = {
  id: "openclaude",
  label: "OpenClaude",
  collect: claudeLike({
    id: "openclaude",
    fallback: path.join(HOME, ".openclaude", "projects"),
    roots: () => [...new Set([process.env.OPENCLAUDE_CONFIG_DIR && path.join(process.env.OPENCLAUDE_CONFIG_DIR, "projects"), path.join(HOME, ".openclaude", "projects")].filter(Boolean))],
  }),
};
