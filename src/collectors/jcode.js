// Jcode (1jehuang/jcode): $JCODE_HOME (default ~/.jcode)/sessions/
//   session_<name>_<ms>_<hex>.json            snapshot: {id, parent_id, working_dir, model, provider_key, env_snapshots, messages}
//   session_<name>_<ms>_<hex>.journal.jsonl    messages appended since the snapshot: {meta, append_messages, append_env_snapshots}
//   *.bak                                     previous snapshot (ignored)
// Messages: {id, role, content: [blocks], display_role?, timestamp, token_usage?}. Assistant token_usage is per request:
// {prompt_tokens (full prompt incl. cache; newer builds), input_tokens, output_tokens, cache_read_input_tokens,
// cache_creation_input_tokens}. input_tokens is the provider's own figure: cache-exclusive for Anthropic, inclusive
// for OpenAI, so input = full prompt - cache read - cache write. Reasoning is inside output_tokens.
// The model is per session; env_snapshots record each model switch with its time.
// Swarm subagents are sessions whose parent_id names the spawner: tokens count toward the root, and their first
// user message is the parent's brief. /fork and /split copy the parent's messages (same ids) into a new session
// marked with a "This session was forked" reminder; forks are the user's own sessions, and copied messages count once.
// User-role messages that are not typed prompts: display_role system/background_task/file_activity, tool results,
// <system-reminder> context, and harness continuations (todo auto-pokes, "[auto]" quality gates, swarm notices).
import fs from "node:fs";
import path from "node:path";
import { HOME, walk, lines, tryJSON, num } from "../util.js";

export const id = "jcode";
export const label = "Jcode";

const SYNTHETIC = /^(<|\[auto\]|\[automated |\[Scheduled task\]|🐝 \*\*Swarm|\*\*Background task|You have \d+ incomplete todo|Your (alignment score|understanding of the user's intent|feedback loop|hill-climbability|completion confidence|end-to-end ownership)|Understand the user's intent better|Improve the goal's feedback loop)/;
const FORK_NOTICE = "<system-reminder>\nThis session was forked";

const textOf = (content) => (Array.isArray(content) ? content : [])
  .filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n").trim();

function readSession(file) {
  const s = tryJSON(fs.readFileSync(file, "utf8"));
  if (!s?.id || !Array.isArray(s.messages)) return null;
  return { id: s.id, parent: s.parent_id || null, cwd: s.working_dir || null, model: s.model || null,
    provider: s.provider_key || "", envs: [...(s.env_snapshots || [])], messages: s.messages };
}

export async function collect(sink) {
  const dir = path.join(process.env.JCODE_HOME || path.join(HOME, ".jcode"), "sessions");
  const files = walk(dir, (n) => /^session_.*\.json$/.test(n));
  const sessions = new Map();
  for (const file of files) {
    let s;
    try { s = readSession(file); } catch { continue; }
    if (!s) continue;
    const journal = file.replace(/\.json$/, ".journal.jsonl");
    if (fs.existsSync(journal)) {
      for await (const line of lines(journal)) {
        const e = tryJSON(line);
        if (!e) continue;
        const m = e.meta || {};
        if ("parent_id" in m) s.parent = m.parent_id || null;
        s.cwd = m.working_dir || s.cwd;
        s.model = m.model || s.model;
        s.provider = m.provider_key || s.provider;
        if (Array.isArray(e.append_env_snapshots)) s.envs.push(...e.append_env_snapshots);
        if (Array.isArray(e.append_messages)) s.messages.push(...e.append_messages);
      }
    }
    s.fork = s.messages.some((m) => m.role === "user" && textOf(m.content).startsWith(FORK_NOTICE));
    sessions.set(s.id, s);
  }

  // A subagent counts toward the nearest ancestor that is a root or a fork.
  const rootOf = (sid) => {
    for (let seen = new Set(); ; seen.add(sid)) {
      const s = sessions.get(sid);
      if (!s?.parent || s.fork || seen.has(s.parent)) return sid;
      sid = s.parent;
    }
  };

  // Originals before forks, so copied messages are credited to the session that produced them.
  const ordered = [...sessions.values()].sort((a, b) => a.fork - b.fork);
  const seen = new Set();
  for (const s of ordered) {
    const session = rootOf(s.id);
    const subagent = session !== s.id;
    const cwd = s.cwd || sessions.get(session)?.cwd || null;
    const switches = s.envs.filter((e) => e?.model && Date.parse(e.captured_at)).map((e) => [Date.parse(e.captured_at), e.model]).sort((a, b) => a[0] - b[0]);
    const modelAt = (ts) => { let m = s.model; for (const [t, model] of switches) if (t <= ts) m = model; return m; };
    const openai = /openai|codex/i.test(s.provider);
    for (const m of s.messages) {
      const ts = Date.parse(m?.timestamp);
      if (!ts || !m.id || seen.has(m.id)) continue;
      seen.add(m.id);
      if (m.role === "assistant") {
        for (const b of m.content || []) if (b?.type === "tool_use" && b.name) sink.tool({ source: id, ts, name: b.name });
        const u = m.token_usage;
        if (!u) continue;
        const input = num(u.input_tokens), read = num(u.cache_read_input_tokens), write = num(u.cache_creation_input_tokens);
        // Records without prompt_tokens: the same split-vs-inclusive rule jcode uses for its context meter.
        const full = u.prompt_tokens != null ? num(u.prompt_tokens)
          : !openai && (write > 0 || read > input || /claude|anthropic/i.test(s.provider)) ? input + read + write : input;
        sink.usage({
          source: id, ts, model: modelAt(ts), session, cwd,
          input: Math.max(0, full - read - write), cacheRead: read, cacheWrite: write, output: num(u.output_tokens),
        });
      } else if (m.role === "user" && !subagent && (!m.display_role || m.display_role === "jarvis_user")) {
        const text = textOf(m.content);
        if (text && !SYNTHETIC.test(text)) sink.prompt({ source: id, ts, session, cwd, text });
      }
    }
  }
  return { files: files.length };
}
