// Qwen Code (a Gemini CLI fork, but its chat log is its own format, so gemini.js's replay does not apply).
// Everything lives under one runtime dir: $QWEN_RUNTIME_DIR, else settings.json advanced.runtimeOutputDir,
// else $QWEN_HOME, else ~/.qwen (same on macOS, Linux and Windows).
//   tokens:  usage/token-usage-YYYY-MM.jsonl — one row per API call, including side calls the chat log never
//            shows (memory extractor, title, subagents). inputTokens includes cachedTokens; whether outputTokens
//            already includes thoughtsTokens depends on authType (OpenAI-style APIs: yes; Gemini/Anthropic: no).
//   chats:   projects/<sanitized-cwd>/chats/<sessionId>.jsonl — one ChatRecord per line
//            { uuid, sessionId, timestamp, type: user|assistant|tool_result|system, subtype, provenance, cwd,
//              message: { role, parts }, usageMetadata, model }. /branch copies records verbatim (same uuid).
//   subagents: projects/<cwd>/subagents/<parentSessionId>/agent-*.jsonl, records carry the parent sessionId.
// Sessions missing from the usage ledger (versions before it existed) fall back to the chat log's usageMetadata.
// Format verified against Qwen Code 0.29.2 (live run) and its source.
import fs from "node:fs";
import path from "node:path";
import { HOME, walk, lines, tryJSON, num } from "../util.js";

export const id = "qwen-code";
export const label = "Qwen Code";

// qwen-code telemetry/gen-ai-usage.ts outputIncludesThoughts()
const OUTPUT_INCLUDES_THOUGHTS = new Set(["openai", "openai-responses", "qwen-oauth", "qwen-subscription"]);

const expand = (p) => (p === "~" || p.startsWith("~/") || p.startsWith("~\\") ? path.join(HOME, p.slice(1)) : p);

function runtimeDirs() {
  const global = process.env.QWEN_HOME ? path.resolve(expand(process.env.QWEN_HOME)) : path.join(HOME, ".qwen");
  const dirs = [global];
  const configured = tryJSON(readText(path.join(global, "settings.json")))?.advanced?.runtimeOutputDir;
  if (typeof configured === "string" && path.isAbsolute(expand(configured))) dirs.push(expand(configured));
  if (process.env.QWEN_RUNTIME_DIR) dirs.push(path.resolve(expand(process.env.QWEN_RUNTIME_DIR)));
  return [...new Set(dirs)];
}

function readText(file) {
  try { return fs.readFileSync(file, "utf8"); } catch { return ""; }
}

const textOf = (parts) => (Array.isArray(parts) ? parts.map((p) => (typeof p?.text === "string" && !p.thought ? p.text : "")).join("").trim() : "");

export async function collect(sink) {
  let files = 0;
  const dirs = runtimeDirs();
  const ledgerSessions = new Set();
  const ledger = [];
  const seenRows = new Set();
  for (const dir of dirs) {
    for (const file of walk(path.join(dir, "usage"), (n) => /^token-usage-\d{4}-\d{2}\.jsonl$/.test(n))) {
      files++;
      for await (const line of lines(file)) {
        const r = tryJSON(line);
        if (!r || typeof r.sessionId !== "string" || seenRows.has(r.id)) continue;
        seenRows.add(r.id);
        const ts = Date.parse(r.timestamp);
        if (!ts) continue;
        ledgerSessions.add(r.sessionId);
        ledger.push({ ...r, ts });
      }
    }
  }

  const cwdOf = new Map();       // sessionId -> cwd
  const modelOf = new Map();     // sessionId -> last model seen (subagent records carry none)
  const seen = new Set();        // record uuids, in case a copy lacks forkedFrom
  const fallback = [];
  const chatFiles = dirs.flatMap((dir) => walk(path.join(dir, "projects"), (n) => n.endsWith(".jsonl"))
    .filter((f) => { const parts = f.split(path.sep); return parts.includes("chats") || parts.includes("subagents"); }));
  // /branch copies every record of the source (same uuid, forkedFrom set); the source keeps them when it is still here
  const chatSessions = new Set(chatFiles.filter((f) => path.basename(path.dirname(f)) === "chats").map((f) => path.basename(f, ".jsonl")));
  for (const file of chatFiles) {
    files++;
    for await (const line of lines(file)) {
      const r = tryJSON(line);
      if (!r || typeof r.sessionId !== "string" || !r.uuid || seen.has(r.uuid)) continue;
      if (r.forkedFrom && chatSessions.has(r.forkedFrom.sessionId)) continue;
      seen.add(r.uuid);
      const ts = Date.parse(r.timestamp);
      if (!ts) continue;
      const session = r.sessionId;
      if (r.cwd && !cwdOf.has(session)) cwdOf.set(session, r.cwd);
      if (r.executionContext?.modelId) modelOf.set(session, r.executionContext.modelId);
      if (r.type === "user" && !r.isSidechain && (!r.subtype || r.subtype === "mid_turn_user_message")
          && (r.provenance === undefined || r.provenance === "real_user")) {
        const text = textOf(r.message?.parts);
        if (text) sink.prompt({ source: id, ts, session, cwd: r.cwd || null, text });
      } else if (r.type === "assistant") {
        if (r.model) modelOf.set(session, r.model);
        for (const p of r.message?.parts || []) if (p?.functionCall?.name) sink.tool({ source: id, ts, name: p.functionCall.name });
        if (r.usageMetadata && !ledgerSessions.has(session)) fallback.push({ ts, session, model: r.model || modelOf.get(session), u: r.usageMetadata });
      }
    }
  }

  for (const r of ledger) {
    const input = num(r.inputTokens), cached = Math.min(num(r.cachedTokens), input);
    sink.usage({
      source: id, ts: r.ts, model: r.model, session: r.sessionId, cwd: cwdOf.get(r.sessionId) || null,
      input: input - cached, cacheRead: cached, cacheWrite: 0,
      output: num(r.outputTokens) + (OUTPUT_INCLUDES_THOUGHTS.has(r.authType) ? 0 : num(r.thoughtsTokens)),
    });
  }
  for (const { ts, session, model, u } of fallback) {
    const prompt = num(u.promptTokenCount), cached = Math.min(num(u.cachedContentTokenCount), prompt), total = num(u.totalTokenCount);
    sink.usage({
      source: id, ts, model: model || "unknown", session, cwd: cwdOf.get(session) || null,
      input: prompt - cached, cacheRead: cached, cacheWrite: 0,
      // totalTokenCount = prompt + output in both conventions, so it settles whether thoughts are already in candidates
      output: total > prompt ? total - prompt : num(u.candidatesTokenCount) + num(u.thoughtsTokenCount),
    });
  }
  return { files };
}
