// Mux by Coder (renamed Xum in 0.32; same data). Home: $XUM_ROOT or $MUX_ROOT, else ~/.xum, legacy ~/.mux and ~/.cmux.
//   sessions/<workspaceId>/chat.jsonl            active history (latest compaction boundary onward)
//   sessions/<workspaceId>/chat-archive.jsonl    sealed pre-compaction history: full history = archive ++ chat
//   sessions/<workspaceId>/headless-usage.jsonl  side calls with no chat row (workspace status, memory), one per line
//   sessions/<owner>/subagent-transcripts/<childId>/…  finished sub-agents (grandchildren flattened alongside)
//   config.json  projects: [[projectPath, {workspaces: [{id, parentWorkspaceId}]}]]; running sub-agents are ordinary
//                workspaces whose entry names a parent.
// Chat rows: {id, role, parts: [{type: "text" | "dynamic-tool", toolName, nestedCalls}], metadata: {timestamp (ms),
// model ("anthropic:claude-…"), usage, providerMetadata, synthetic, agentInitiated, muxMetadata: {type}}}. One assistant
// row sums every step of its turn. usage (AI SDK v6): inputTokens includes cache reads and writes, outputTokens includes
// reasoningTokens; cache writes are only in providerMetadata.anthropic.cacheCreationInputTokens.
// session-usage.json and analytics/ are rollups of these same rows, so they are not read.
import fs from "node:fs";
import path from "node:path";
import { HOME, lines, tryJSON, num } from "../util.js";

export const id = "mux";
export const label = "Mux";

const CHAT_FILES = ["chat-archive.jsonl", "chat.jsonl"];
const HEADLESS = "headless-usage.jsonl";

function homes() {
  const env = process.env.XUM_ROOT || process.env.MUX_ROOT;
  return [...new Set([env, ...[".xum", ".mux", ".cmux"].map((d) => path.join(HOME, d))].filter(Boolean))];
}

const dirs = (p) => {
  try { return fs.readdirSync(p, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return []; }
};

/** workspaceId -> { project, parent } from config.json. */
function readConfig(home, out) {
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8")); } catch { return; }
  const projects = Array.isArray(cfg?.projects) ? cfg.projects : Object.entries(cfg?.projects || {});
  for (const [project, p] of projects) {
    for (const w of p?.workspaces || []) {
      if (w?.id) out.set(w.id, { project, parent: w.parentWorkspaceId || null });
    }
  }
}

/** "anthropic:claude-haiku-5-5", "openrouter:anthropic/claude-x" -> bare model id */
const bareModel = (m) => (typeof m === "string" ? m.slice(m.indexOf(":") + 1).split("/").pop() : m);

function tokens(meta) {
  const u = meta.usage;
  if (!u) return null;
  const cacheRead = num(u.cachedInputTokens ?? u.inputTokenDetails?.cacheReadTokens);
  const cacheWrite = num(meta.providerMetadata?.anthropic?.cacheCreationInputTokens ?? u.inputTokenDetails?.cacheWriteTokens);
  const out = num(u.outputTokens), reasoning = num(u.reasoningTokens);
  return {
    input: Math.max(0, num(u.inputTokens) - cacheRead - cacheWrite),
    cacheRead, cacheWrite,
    output: out >= reasoning ? out : out + reasoning, // old rows stored reasoning-exclusive output
  };
}

function promptText(m) {
  const md = m.metadata || {};
  const type = md.muxMetadata?.type;
  if (md.synthetic || md.agentInitiated || md.muxMetadata?.artifactInteraction || (type && type !== "normal")) return "";
  return (m.parts || []).filter((p) => p?.type === "text").map((p) => p.text).join(" ").trim();
}

export async function collect(sink) {
  const meta = new Map();
  const roots = homes();
  for (const home of roots) readConfig(home, meta);
  const rootOf = (wid) => {
    for (let i = 0, w = wid; i < 32; i++) {
      const parent = meta.get(w)?.parent;
      if (!parent) return w;
      w = parent;
    }
    return wid;
  };

  // [dir, workspaceId, owner]: owner is the workspace whose subagent-transcripts holds the dir (null when top-level)
  const units = [];
  for (const home of roots) {
    const sessions = path.join(home, "sessions");
    for (const wid of dirs(sessions)) {
      units.push([path.join(sessions, wid), wid, null]);
      const sub = path.join(sessions, wid, "subagent-transcripts");
      for (const child of dirs(sub)) units.push([path.join(sub, child), child, wid]);
    }
  }

  let files = 0;
  const seen = new Set();
  for (const [dir, wid, owner] of units) {
    const session = rootOf(owner ?? wid);
    const child = owner !== null || session !== wid;
    const cwd = meta.get(session)?.project ?? null;
    for (const name of CHAT_FILES) {
      const file = path.join(dir, name);
      if (!fs.existsSync(file)) continue;
      files++;
      for await (const line of lines(file)) {
        const m = tryJSON(line);
        const md = m?.metadata;
        if (!md || !m.id) continue;
        const key = `${wid}|${m.id}`; // a live child and its rolled-up copy, or a crash-interrupted rotation
        if (seen.has(key)) continue;
        seen.add(key);
        const ts = num(md.timestamp);
        if (!ts) continue;
        if (m.role === "assistant") {
          const t = tokens(md);
          if (t) sink.usage({ source: id, ts, model: bareModel(md.metadataModel || md.model), session, cwd, ...t });
          for (const p of m.parts || []) {
            if (p?.type !== "dynamic-tool" && p?.type !== "tool-invocation") continue;
            const name = p.toolName ?? p.toolInvocation?.toolName;
            if (name) sink.tool({ source: id, ts, name });
            for (const n of p.nestedCalls || []) if (n?.toolName) sink.tool({ source: id, ts, name: n.toolName });
          }
        } else if (m.role === "user" && !child) {
          const text = promptText(m);
          if (text && !text.startsWith("<")) sink.prompt({ source: id, ts, session, cwd, text });
        }
      }
    }
    const file = path.join(dir, HEADLESS);
    if (!fs.existsSync(file)) continue;
    files++;
    for await (const line of lines(file)) {
      const r = tryJSON(line);
      const ts = num(r?.timestamp);
      const key = `${wid}|${line}`;
      if (!ts || !r.usage || seen.has(key)) continue;
      seen.add(key);
      sink.usage({ source: id, ts, model: bareModel(r.metadataModel || r.model), session, cwd, ...tokens(r) });
    }
  }
  return { files };
}
