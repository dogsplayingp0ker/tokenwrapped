// CodeBuddy Code (Tencent): <home>/projects/<cwd-slug>/<session>.jsonl, subagents and team members in
// <home>/projects/<cwd-slug>/<session>/subagents/<agent>.jsonl. <home> is CODEBUDDY_CONFIG_DIR or ~/.codebuddy.
// Lines are OpenAI Agents SDK items: {type:"message", role, content}, {type:"function_call", name, callId},
// {type:"function_call_result"}, plus bookkeeping (session-meta, file-history-snapshot, turn-metrics).
// Each model response stamps providerData {messageId, model, usage, rawUsage} on every item it produced (a
// text message and its tool calls), so usage is deduped on providerData.messageId. turn-metrics only repeat
// per-turn totals and are ignored. usage.inputTokens includes cached tokens for OpenAI-shaped responses.
import path from "node:path";
import { HOME, walk, lines, tryJSON, num } from "../util.js";

export const id = "codebuddy";
export const label = "CodeBuddy Code";

function roots() {
  const dirs = [];
  if (process.env.CODEBUDDY_CONFIG_DIR?.trim()) dirs.push(path.join(process.env.CODEBUDDY_CONFIG_DIR.trim(), "projects"));
  dirs.push(path.join(HOME, ".codebuddy", "projects"));
  return [...new Set(dirs)];
}

const firstPositive = (...v) => v.find((n) => typeof n === "number" && n > 0) ?? 0;
const details = (u) => [u.inputTokensDetails].flat().reduce((s, d) => s + num(d?.cached_tokens), 0);
// mirrors CodeBuddy's UsageUtils.getCacheReadTokens / getCacheCreationTokens
const cacheRead = (u) => firstPositive(u.cache_read_input_tokens, u.cacheReadInputTokens, details(u), u.prompt_tokens_details?.cached_tokens, u.prompt_cache_hit_tokens);
const cacheWrite = (u) => firstPositive(u.cache_creation_input_tokens, u.cacheCreationInputTokens, u.prompt_cache_write_tokens);
const includesCache = (u) => ["prompt_tokens", "prompt_tokens_details", "prompt_cache_hit_tokens", "prompt_cache_miss_tokens", "inputTokensDetails"].some((k) => k in u);

function promptText(content) {
  const text = typeof content === "string" ? content
    : Array.isArray(content) ? content.filter((b) => b?.type === "input_text" || b?.type === "text").map((b) => b.text).join(" ") : "";
  return text.trim();
}

export async function collect(sink) {
  const files = [];
  for (const root of roots()) {
    for (const file of walk(root, (n) => n.endsWith(".jsonl"))) {
      const rel = path.relative(root, file).split(path.sep);
      const sub = rel.lastIndexOf("subagents");
      files.push({ file, parent: sub > 0 ? rel[sub - 1] : null });
    }
  }
  files.sort((a, b) => !!a.parent - !!b.parent); // parents first: their cwd is known before their subagents

  const seenMsg = new Set(), seenTool = new Set(), seenPrompt = new Set();
  const cwdOf = new Map();
  for (const { file, parent } of files) {
    const own = path.basename(file, ".jsonl");
    for await (const line of lines(file)) {
      const d = tryJSON(line);
      if (!d || (d.type !== "message" && d.type !== "function_call")) continue;
      const ts = typeof d.timestamp === "number" ? d.timestamp : Date.parse(d.timestamp);
      if (!ts) continue;
      const pd = d.providerData || {};
      const session = parent || d.sessionId || own;
      const cwd = (parent && cwdOf.get(parent)) || d.cwd || null;
      if (!parent && d.cwd && !cwdOf.has(session)) cwdOf.set(session, d.cwd);

      const key = pd.messageId || d.id;
      if (pd.usage && key && !seenMsg.has(key)) {
        seenMsg.add(key);
        const u = pd.usage;
        const raw = pd.rawUsage && typeof pd.rawUsage === "object" ? pd.rawUsage : u;
        const cr = cacheRead(raw), cw = cacheWrite(raw);
        const input = includesCache(raw) ? Math.max(0, num(u.inputTokens) - cr - cw) : num(u.inputTokens);
        sink.usage({ source: id, ts, model: pd.model || pd.requestModelId, session, cwd, input, cacheRead: cr, cacheWrite: cw, output: num(u.outputTokens) });
      }
      if (d.type === "function_call") {
        const tk = d.callId || d.id;
        if (d.name && !seenTool.has(tk)) { seenTool.add(tk); sink.tool({ source: id, ts, name: d.name }); }
      } else if (!parent && d.role === "user" && !pd.isMeta && !pd.skipRun && !seenPrompt.has(d.id ?? ts)) {
        seenPrompt.add(d.id ?? ts);
        const text = promptText(d.content);
        if (!text || text.startsWith("<")) continue;
        sink.prompt({ source: id, ts, session, cwd, text });
      }
    }
  }
  return { files: files.length };
}
