// omp (oh-my-pi) and pi (pi-mono coding agent): one JSONL format, two homes.
//   <agentDir>/sessions/<cwd-slug>/<ISO>_<uuid>.jsonl          top-level session
//   <agentDir>/sessions/<cwd-slug>/<ISO>_<uuid>/<Agent>.jsonl  subagents (may nest deeper)
// Lines: {type:"session", id, cwd} header; {type:"message", id, timestamp, message:{role, content, model, usage}};
// {type:"model_usage", model, usage, purpose} for side calls the harness makes (titles, judges, probes, cache warms).
// usage.input excludes cache tokens: input + output + cacheRead + cacheWrite === totalTokens on every real message.
// Forks and context-sharing subagents copy earlier entries verbatim (same id and timestamp) into the new file,
// so usage, tools and prompts are deduped on id + timestamp. Entry ids are 8 hex chars, so id alone can collide.
// Subagent files count toward their parent session (directory uuid) and never yield prompts: their first
// "user" message is a brief written by the parent agent.
import path from "node:path";
import { HOME, walk, lines, tryJSON, num } from "../util.js";

export const id = "omp";
export const label = "omp";

const PI_DIR = path.join(HOME, ".pi", "agent");

// omp documents PI_CODING_AGENT_DIR ("Session storage directory (default: ~/.omp/agent)"); pi uses the same name,
// so the override is read for omp only and ignored when it points at pi's own default.
function ompRoots() {
  const dirs = [];
  const env = process.env.PI_CODING_AGENT_DIR;
  if (env && path.resolve(env) !== PI_DIR) dirs.push(path.join(env, "sessions"));
  dirs.push(path.join(HOME, ".omp", "agent", "sessions"));
  return [...new Set(dirs)];
}

/** "anthropic/claude-opus-5-5" or "~typesafe/jev-latest" -> bare model id. */
export const bareModel = (m) => (typeof m === "string" ? m.replace(/^~/, "").split("/").pop() : m);
export const uuidOf = (name) => name.slice(name.indexOf("_") + 1).replace(/\.jsonl$/, "");

/** Text blocks of a message's content (a string or a block array), joined with `sep`. */
export const contentText = (content, sep = " ") => (typeof content === "string" ? content
  : Array.isArray(content) ? content.filter((b) => b?.type === "text").map((b) => b.text).join(sep) : "");

function promptText(content) {
  const text = contentText(content);
  // attached files arrive as leading <file name="…"></file> tags before the typed text
  return text.replace(/^(\s*<file\b[^>]*>[\s\S]*?<\/file>)+/, "").trim();
}

export function sessionCollector(source, roots) {
  return async function collect(sink) {
    const files = [];
    for (const root of roots()) {
      for (const file of walk(root, (n) => n.endsWith(".jsonl"))) {
        const rel = path.relative(root, file).split(path.sep);
        // top-level files first: copied entries then count toward the session that owns them, and parent cwds are known
        files.push({ file, top: rel.length === 2, parent: rel.length > 2 ? uuidOf(rel[1]) : null });
      }
    }
    files.sort((a, b) => b.top - a.top);

    const seen = new Set();          // id|timestamp of usage-bearing entries already emitted
    const seenPrompt = new Set();
    const cwdOf = new Map();         // top-level session id -> cwd
    for (const { file, top, parent } of files) {
      let session = top ? uuidOf(path.basename(file)) : parent;
      let cwd = top ? null : cwdOf.get(parent) ?? null;
      for await (const line of lines(file)) {
        const d = tryJSON(line);
        if (!d) continue;
        if (d.type === "session") {
          if (top) { session = d.id || session; cwd = d.cwd || cwd; cwdOf.set(session, cwd); }
          else cwd ??= d.cwd || null;
          continue;
        }
        const isUsage = d.type === "model_usage";
        if (d.type !== "message" && !isUsage) continue;
        const ts = Date.parse(d.timestamp);
        if (!ts) continue;
        const key = `${d.id}|${d.timestamp}`;
        const m = isUsage ? d : d.message;
        if (!m) continue;

        if (isUsage || m.role === "assistant") {
          if (seen.has(key)) continue;
          seen.add(key);
          const u = m.usage;
          if (u) {
            sink.usage({
              source, ts, model: bareModel(m.model), session, cwd,
              input: num(u.input), cacheRead: num(u.cacheRead), cacheWrite: num(u.cacheWrite), output: num(u.output),
            });
          }
          if (!isUsage && Array.isArray(m.content)) {
            for (const b of m.content) if (b?.type === "toolCall" && b.name) sink.tool({ source, ts, name: b.name });
          }
        } else if (top && m.role === "user" && m.attribution !== "agent") {
          if (seenPrompt.has(key)) continue;
          seenPrompt.add(key);
          const text = promptText(m.content);
          if (!text || text.startsWith("<")) continue;
          sink.prompt({ source, ts, session, cwd, text });
        }
      }
    }
    return { files: files.length };
  };
}

export const collect = sessionCollector(id, ompRoots);
export const pi = { id: "pi", label: "pi", collect: sessionCollector("pi", () => [path.join(PI_DIR, "sessions")]) };
