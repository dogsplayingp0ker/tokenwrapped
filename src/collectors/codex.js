// OpenAI Codex CLI: ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl
// token_count events carry a cumulative total; we attribute the delta between events to each event's timestamp.
import path from "node:path";
import { HOME, walk, lines, tryJSON, num } from "../util.js";

export const id = "codex";
export const label = "Codex";

export async function collect(sink) {
  const base = process.env.CODEX_HOME || path.join(HOME, ".codex");
  const files = ["sessions", "archived_sessions"].flatMap((d) => walk(path.join(base, d), (n) => n.endsWith(".jsonl")));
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
  }
  return { files: files.length };
}
