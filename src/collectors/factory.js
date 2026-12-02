// Factory Droid: ~/.factory/sessions/<cwd-slug>/<session>.jsonl beside <session>.settings.json (older builds kept both
// directly in sessions/). FACTORY_HOME_OVERRIDE replaces the home directory Droid puts .factory in.
//   .jsonl: {type:"session_start", id, cwd, parent?, forkedAtMessageId?, callingSessionId?}, then
//           {type:"message", id, timestamp, message:{role, content[], modelId?, visibility?}}
//   .settings.json: { model, tokenUsage:{inputTokens, outputTokens, cacheCreationTokens, cacheReadTokens, thinkingTokens} }
// The transcript carries no token counts: Droid keeps one running total per session in tokenUsage, so usage is one
// record per session, dated at its first own assistant message. inputTokens excludes cache, and outputTokens already
// includes thinking (thinkingTokens only breaks it out: a resumed turn's per-call outputs 274 + 53 grew outputTokens by
// 327 while thinkingTokens was 102). tokenUsage counts only the session's own calls; inclusiveTokenUsage adds its
// subagents, which have session files of their own, so it is not used.
// Forks copy the parent's messages up to forkedAtMessageId verbatim (same ids) and start a fresh tokenUsage.
// Subagent sessions (callingSessionId) count toward the session that called them and never yield prompts: their first
// user message is the parent's brief. "context-…" user messages and visibility "llm_only" ones are injected, not typed.
// Verified live against droid 1.25.0 (BYOK custom model, FACTORY_AIRGAP_ENABLED, no Factory login).
import fs from "node:fs";
import path from "node:path";
import { HOME, walk, lines, tryJSON, num } from "../util.js";

export const id = "factory";
export const label = "Factory Droid";

const factoryDir = () => path.join(process.env.FACTORY_HOME_OVERRIDE || HOME, ".factory");

/** settings.json may be JSONC; full-line comments are the only extension seen in the wild. */
function readJsonc(file) {
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch { return null; }
  return tryJSON(text) ?? tryJSON(text.replace(/^\s*\/\/.*$/gm, ""));
}

/** BYOK models are recorded as "custom:<Display-Name>-<index>" (index into settings.json customModels); map them to
 *  the upstream model id. Provider-connected ones are "custom:<provider>/<model>". */
function customModels(dir) {
  const settings = readJsonc(path.join(dir, "settings.json"));
  const legacy = readJsonc(path.join(dir, "config.json"));
  return [
    ...(Array.isArray(settings?.customModels) ? settings.customModels : []),
    ...(Array.isArray(legacy?.custom_models) ? legacy.custom_models.map((m) => ({ model: m?.model, displayName: m?.model_display_name })) : []),
  ];
}

function resolveModel(model, custom) {
  if (typeof model !== "string" || !model.startsWith("custom:")) return model;
  const rest = model.slice(7);
  if (rest.includes("/")) return rest.slice(rest.lastIndexOf("/") + 1);
  const slug = (m) => String(m?.displayName ?? "").trim().replace(/\s+/g, "-");
  const [, name, index] = rest.match(/^(.*)-(\d+)$/) || [];
  const hit = (name && slug(custom[+index]) === name && custom[+index]) || custom.find((m) => slug(m) === name) || custom[+index];
  return hit?.model || rest;
}

function promptText(content) {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content) || content.some((b) => b?.type === "tool_result")) return "";
  return content.filter((b) => b?.type === "text").map((b) => b.text).join(" ").trim();
}

async function header(file) {
  for await (const line of lines(file)) return tryJSON(line);
  return null;
}

export async function collect(sink) {
  const dir = factoryDir();
  const files = walk(path.join(dir, "sessions"), (n) => n.endsWith(".jsonl"));
  if (!files.length) return { files: 0 };
  const custom = customModels(dir);

  const sessions = [];
  const caller = new Map();                     // subagent session id -> calling session id
  for (const file of files) {
    const h = await header(file);
    const s = h?.type === "session_start" ? h : {};
    const sid = s.id || path.basename(file, ".jsonl");
    if (s.callingSessionId) caller.set(sid, s.callingSessionId);
    sessions.push({ file, sid, cwd: s.cwd || null, forkedAt: s.forkedAtMessageId || null, fork: !!s.parent });
  }
  const rootOf = (sid) => { const seen = new Set(); while (caller.has(sid) && !seen.has(sid)) { seen.add(sid); sid = caller.get(sid); } return sid; };
  const cwdOf = new Map(sessions.map((s) => [s.sid, s.cwd]));
  sessions.sort((a, b) => a.fork - b.fork);     // originals first, so copied messages count where they were written

  const seenMsg = new Set(), seenTool = new Set();
  for (const { file, sid, cwd, forkedAt } of sessions) {
    const root = rootOf(sid), sub = root !== sid;
    const rootCwd = cwdOf.get(root) ?? cwd;
    let copied = !!forkedAt, firstTs = 0, lastTs = 0, model = null;
    for await (const line of lines(file)) {
      if (!line.includes('"type":"message"')) continue;
      const d = tryJSON(line);
      const m = d?.message;
      if (!m) continue;
      const own = !copied;
      if (copied && d.id === forkedAt) copied = false;
      const ts = Date.parse(d.timestamp);
      if (!ts || seenMsg.has(d.id)) continue;
      seenMsg.add(d.id);
      if (m.role === "assistant") {
        if (own) { firstTs ||= ts; model = m.modelId || model; }
        lastTs = ts;
        if (Array.isArray(m.content)) {
          for (const b of m.content) {
            if (b?.type !== "tool_use" || !b.name || seenTool.has(b.id)) continue;
            seenTool.add(b.id);
            sink.tool({ source: id, ts, name: b.name });
          }
        }
      } else if (m.role === "user" && !sub && m.visibility !== "llm_only" && !String(d.id).startsWith("context-")) {
        const text = promptText(m.content);
        if (text && !text.startsWith("<")) sink.prompt({ source: id, ts, session: root, cwd: rootCwd, text });
      }
    }

    const settings = readJsonc(file.replace(/\.jsonl$/, ".settings.json"));
    const u = settings?.tokenUsage;
    if (!u) continue;
    const usage = { input: num(u.inputTokens), cacheRead: num(u.cacheReadTokens), cacheWrite: num(u.cacheCreationTokens), output: num(u.outputTokens) };
    if (!(usage.input + usage.cacheRead + usage.cacheWrite + usage.output)) continue;
    let ts = firstTs || lastTs;
    if (!ts) try { ts = fs.statSync(file).mtimeMs; } catch { continue; }
    sink.usage({ source: id, ts, model: resolveModel(settings.model || model, custom), session: root, cwd: rootCwd, ...usage });
  }
  return { files: files.length };
}
