// Amp (Sourcegraph): only Amp builds up to about April 2026 saved threads on disk. Current Amp keeps threads on
// ampcode.com and writes no token counts locally, so this reads what those builds left behind:
//   $XDG_DATA_HOME/amp/threads/T-<uuid>.json (XDG_DATA_HOME, else ~/.local/share, on every OS), one JSON document per
//   thread: { id, created (ms), env.initial.trees[0].uri ("file:///…" workspace), mainThreadID (subagent threads),
//   forkPointIndex (forks: messages[0..forkPointIndex] are copies of the parent's), messages[], usageLedger }
//   assistant message usage: { model, inputTokens, outputTokens, cacheCreationInputTokens, cacheReadInputTokens, timestamp }
//     Claude: inputTokens excludes cache. Other providers: Amp records inputTokens 0 and puts the uncached prompt tokens
//     in cacheCreationInputTokens, so for them those count as input.
//   user messages: typed prompts carry meta.sentAt (ms); tool results ride on user messages without it.
//   usageLedger.events (builds from about Oct 2025 to Jan 2026): { timestamp, model, tokens:{input, output}, operationType }.
//     "inference" repeats the message usage and "subagent" repeats the subagent thread's own file, so only side calls
//     (titles, summaries, oracle, codebase search, course correction) are taken from it; it records no cache split.
// Format read from the @sourcegraph/amp CLI bundles 0.0.1766981979 and 0.0.1773446697 (dist/main.js); no live run,
// since Amp needs an ampcode.com account.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HOME, walk, tryJSON, num, providerOf } from "../util.js";

export const id = "amp";
export const label = "Amp";

function roots() {
  const dirs = [];
  if (process.env.XDG_DATA_HOME) dirs.push(path.join(process.env.XDG_DATA_HOME, "amp", "threads"));
  dirs.push(path.join(HOME, ".local", "share", "amp", "threads"));
  return [...new Set(dirs)];
}

const DUPLICATE_LEDGER_OPS = new Set(["inference", "subagent"]);

function cwdOf(thread) {
  const uri = thread.env?.initial?.trees?.[0]?.uri;
  if (typeof uri !== "string" || !uri.startsWith("file:")) return null;
  try { return fileURLToPath(uri); } catch { return null; }
}

function usageRow(u) {
  const model = typeof u.model === "string" ? u.model : null;
  const anthropic = providerOf(String(model).toLowerCase()) === "Anthropic";
  const created = num(u.cacheCreationInputTokens);
  return {
    model,
    input: num(u.inputTokens) + (anthropic ? 0 : created), cacheRead: num(u.cacheReadInputTokens),
    cacheWrite: anthropic ? created : 0, output: num(u.outputTokens),
  };
}

function promptText(content) {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content) || content.some((b) => b?.type === "tool_result")) return "";
  return content.filter((b) => b?.type === "text").map((b) => b.text).join(" ").trim();
}

export async function collect(sink) {
  const files = roots().flatMap((r) => walk(r, (n) => /^T-.*\.json$/.test(n)));
  const seenTool = new Set();
  for (const file of files) {
    let thread;
    try { thread = tryJSON(fs.readFileSync(file, "utf8")); } catch { continue; }
    if (!thread || !Array.isArray(thread.messages)) continue;
    const own = thread.id || path.basename(file, ".json");
    const session = thread.mainThreadID || own, sub = session !== own;
    const cwd = cwdOf(thread);
    const copied = Number.isInteger(thread.forkPointIndex) ? thread.forkPointIndex : -1;
    let lastTs = num(thread.created);

    thread.messages.forEach((m, i) => {
      if (m?.role === "user" && num(m.meta?.sentAt)) lastTs = num(m.meta.sentAt);
      if (i <= copied || !m) return;
      if (m.role === "assistant") {
        const ts = Date.parse(m.usage?.timestamp) || lastTs;
        if (!ts) return;
        if (m.usage) sink.usage({ source: id, ts, session, cwd, ...usageRow(m.usage) });
        for (const b of Array.isArray(m.content) ? m.content : []) {
          if (b?.type !== "tool_use" || !b.name || seenTool.has(b.id)) continue;
          seenTool.add(b.id);
          sink.tool({ source: id, ts, name: b.name });
        }
      } else if (m.role === "user" && !sub && m.source?.type !== "course-correction") {
        const text = promptText(m.content);
        if (text && !text.startsWith("<") && lastTs) sink.prompt({ source: id, ts: num(m.meta?.sentAt) || lastTs, session, cwd, text });
      }
    });

    for (const e of thread.usageLedger?.events || []) {
      if (!e || DUPLICATE_LEDGER_OPS.has(e.operationType)) continue;
      const ts = Date.parse(e.timestamp) || num(thread.created);
      const input = num(e.tokens?.input), output = num(e.tokens?.output);
      if (ts && (input || output)) sink.usage({ source: id, ts, model: e.model, session, cwd, input, cacheRead: 0, cacheWrite: 0, output });
    }
  }
  return { files: files.length };
}
