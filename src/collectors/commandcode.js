// Command Code (Langbase): ~/.commandcode/projects/<cwd-slug>/<session>.jsonl (USERPROFILE on Windows; no override).
// Sidecars <session>.checkpoints.jsonl / .prompts.jsonl / .meta.json / .v2.bak are not transcripts.
// v3 files: a {type:"session", id, cwd} header, then {type:"message", timestamp, message:{role, content, meta},
// usage?, model?}. Assistant lines carry one model call's usage {inputTokens, outputTokens, cacheReadTokens,
// cacheWriteTokens}, where inputTokens is the AI SDK total (it includes cache reads and writes).
// Forks (--fork-session, /branch) copy the parent's messages into a new file with the same meta.messageId,
// so usage, tools and prompts are deduped on it. Subagent runs are not saved; their result carries only
// "<usage>total_tokens: N" (input + output), counted as unsplit tokens for the calling session.
// Older v2 files ({message, metadata, timestamp} lines) have no usage: prompts and tools only.
import path from "node:path";
import { HOME, walk, lines, tryJSON, num } from "../util.js";

export const id = "commandcode";
export const label = "Command Code";

const PROMPT_SOURCES = new Set(["user", "steering", "followup"]); // typed by the user (queued while the agent ran)
const SUBAGENT_USAGE = /<usage>total_tokens: (\d+)\ntool_uses: \d+\nturns: \d+\nduration_ms: \d+<\/usage>$/;
const bareModel = (m) => (typeof m === "string" ? m.split("/").pop() : m);

function textOf(content) {
  return typeof content === "string" ? content
    : Array.isArray(content) ? content.filter((b) => b?.type === "text").map((b) => b.text).join(" ") : "";
}

export async function collect(sink) {
  const root = path.join(HOME, ".commandcode", "projects");
  const files = walk(root, (n) => n.endsWith(".jsonl") && !n.includes(".checkpoints.") && !n.includes(".prompts."));
  const seenMsg = new Set();
  const toolModel = new Map(); // tool_use id -> model that called it
  for (const file of files) {
    let session = path.basename(file, ".jsonl"), cwd = null;
    for await (const line of lines(file)) {
      const d = tryJSON(line);
      if (!d) continue;
      if (d.type === "session") { cwd = d.cwd || cwd; continue; }
      const v2 = d.type === undefined && d.message;
      if (d.type !== "message" && !v2) continue;
      const m = d.message || {};
      const meta = (v2 ? d.metadata : m.meta) || {};
      const ts = Date.parse(d.timestamp) || meta.createdAt;
      if (!ts) continue;
      const key = meta.messageId || `${d.id}|${d.timestamp}`;
      if (seenMsg.has(key)) continue;
      seenMsg.add(key);

      if (m.role === "assistant") {
        const model = bareModel(d.model);
        const u = d.usage;
        if (u) {
          const cacheRead = num(u.cacheReadTokens), cacheWrite = num(u.cacheWriteTokens);
          sink.usage({ source: id, ts, model, session, cwd, input: Math.max(0, num(u.inputTokens) - cacheRead - cacheWrite), cacheRead, cacheWrite, output: num(u.outputTokens) });
        }
        for (const b of Array.isArray(m.content) ? m.content : []) {
          const name = b?.type === "tool_use" ? b.name : b?.type === "tool-call" ? b.toolName : null;
          if (!name) continue;
          toolModel.set(b.id || b.toolCallId, model);
          sink.tool({ source: id, ts, name });
        }
      } else if (m.role === "user" && Array.isArray(m.content) && m.content.some((b) => b?.type === "tool_result")) {
        for (const b of m.content) {
          const hit = b?.type === "tool_result" && SUBAGENT_USAGE.exec(textOf(b.content).trimEnd());
          if (!hit) continue;
          sink.usage({ source: id, ts, model: toolModel.get(b.tool_use_id), session, cwd, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, unsplit: Number(hit[1]) });
        }
      } else if (m.role === "user" && !meta.isMeta && !meta.isAutomated && !meta.isSummary && (!meta.source || PROMPT_SOURCES.has(meta.source))) {
        const text = textOf(m.content).trim();
        if (!text || text.startsWith("<")) continue;
        sink.prompt({ source: id, ts, session, cwd, text });
      }
    }
  }
  return { files: files.length };
}
