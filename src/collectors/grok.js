// Grok Build (xAI's `grok` CLI): $GROK_HOME (default ~/.grok)/sessions/<url-encoded cwd>/<session id>/
//   summary.json   { info:{id, cwd}, created_at, session_kind ("subagent" for children), parent_session_id (forks) }
//   usage.json     { session:{…}, turns:[{ endedAt, modelUsage:{ <model>:{ inputTokens, outputTokens, cachedReadTokens,
//                    cacheCreationTokens, reasoningTokens, totalTokens } } }] }  one entry per finished turn
//   updates.jsonl  ACP session updates: user_message_chunk (typed prompts), tool_call (one per tool call)
//   subagents/<child id>/meta.json  { parent_session_id, child_session_id }
// usage.json inputTokens includes cached tokens (input = inputTokens - cachedReadTokens - cacheCreationTokens).
// A session's usage already includes its subagents' calls (parent: 4 model calls = 2 own + the child's 2), so subagent
// sessions add only their tool calls, credited to the root session; their prompt is the parent's brief.
// Forks (--fork-session) copy turns and updates verbatim: usage is deduped on turn endedAt, prompts on their original
// eventId + agentTimestampMs, tools on toolCallId, and sessions without parent_session_id are read first.
// Verified live against grok 1.0.98 (BYOK [model.*] with api_backend = "messages", no xAI login).
import fs from "node:fs";
import path from "node:path";
import { HOME, lines, tryJSON, num } from "../util.js";

export const id = "grok";
export const label = "Grok Build";

const readJson = (file) => { try { return tryJSON(fs.readFileSync(file, "utf8")); } catch { return null; } };
const subdirs = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name)); } catch { return []; } };

/** One usage row from a usage.json counter. Reasoning is added to output only when the counter keeps it outside
 *  outputTokens (totalTokens = inputTokens + outputTokens + reasoningTokens). */
function split(u) {
  const cacheRead = num(u.cachedReadTokens), cacheWrite = num(u.cacheCreationTokens), out = num(u.outputTokens), r = num(u.reasoningTokens);
  const inTotal = num(u.inputTokens);
  return {
    input: Math.max(0, inTotal - cacheRead - cacheWrite), cacheRead, cacheWrite,
    output: out + (r > 0 && num(u.totalTokens) === inTotal + out + r ? r : 0),
  };
}

export async function collect(sink) {
  const root = path.join(process.env.GROK_HOME || path.join(HOME, ".grok"), "sessions");
  const sessions = [];
  const parentOf = new Map();                                // subagent session id -> spawning session id
  for (const cwdDir of subdirs(root)) {
    for (const dir of subdirs(cwdDir)) {
      const summary = readJson(path.join(dir, "summary.json"));
      if (!summary) continue;
      const sid = summary.info?.id || path.basename(dir);
      let cwd = summary.info?.cwd;
      if (!cwd) try { cwd = decodeURIComponent(path.basename(cwdDir)); } catch { cwd = null; }
      sessions.push({ dir, sid, cwd, summary });
      for (const sub of subdirs(path.join(dir, "subagents"))) {
        const meta = readJson(path.join(sub, "meta.json"));
        if (meta?.child_session_id) parentOf.set(meta.child_session_id, meta.parent_session_id || sid);
      }
    }
  }
  const rootOf = (sid) => { const seen = new Set(); while (parentOf.has(sid) && !seen.has(sid)) { seen.add(sid); sid = parentOf.get(sid); } return sid; };
  const cwdOf = new Map(sessions.map((s) => [s.sid, s.cwd]));
  sessions.sort((a, b) => !!a.summary.parent_session_id - !!b.summary.parent_session_id);

  const seenTurn = new Set(), seenPrompt = new Set(), seenTool = new Set();
  for (const { dir, sid, cwd, summary } of sessions) {
    const owner = rootOf(sid), sub = owner !== sid || summary.session_kind === "subagent";
    const ownerCwd = cwdOf.get(owner) ?? cwd;

    if (!sub) {
      const usage = readJson(path.join(dir, "usage.json"));
      const turns = Array.isArray(usage?.turns) && usage.turns.length ? usage.turns
        : usage?.session ? [{ ...usage.session, endedAt: usage.updatedAt }] : [];
      for (const t of turns) {
        const ts = Date.parse(t.endedAt);
        if (!ts || seenTurn.has(t.endedAt)) continue;
        seenTurn.add(t.endedAt);
        const byModel = t.modelUsage && Object.keys(t.modelUsage).length ? Object.entries(t.modelUsage) : [[t.primaryModelId, t]];
        for (const [model, u] of byModel) {
          const row = split(u || {});
          if (row.input + row.cacheRead + row.cacheWrite + row.output) sink.usage({ source: id, ts, model, session: owner, cwd: ownerCwd, ...row });
        }
      }
    }

    const file = path.join(dir, "updates.jsonl");
    if (!fs.existsSync(file)) continue;
    let prompt = null;                                       // consecutive chunks of one prompt
    const flush = () => {
      if (!prompt) return;
      const text = prompt.parts.join("").trim();
      if (text && !text.startsWith("<") && !seenPrompt.has(prompt.key)) {
        seenPrompt.add(prompt.key);
        sink.prompt({ source: id, ts: prompt.ts, session: owner, cwd: ownerCwd, text });
      }
      prompt = null;
    };
    for await (const line of lines(file)) {
      const d = tryJSON(line);
      const u = d?.params?.update;
      if (!u) continue;
      const meta = d.params._meta || {};
      const ts = num(meta.agentTimestampMs) || Math.floor(num(d.timestamp_us) / 1000) || num(d.timestamp) * 1000;
      if (u.sessionUpdate === "user_message_chunk") {
        if (sub) continue;
        const idx = u._meta?.promptIndex;
        if (prompt && prompt.idx !== idx) flush();
        prompt ??= { idx, ts, key: `${meta.eventId}|${meta.agentTimestampMs ?? d.timestamp_us}`, parts: [] };
        if (u.content?.type === "text" && typeof u.content.text === "string") prompt.parts.push(u.content.text);
        continue;
      }
      flush();
      if (u.sessionUpdate === "tool_call" && u.toolCallId && !seenTool.has(u.toolCallId)) {
        const name = u._meta?.["x.ai/tool"]?.name || meta.updateParams?.title || u.title;
        if (!name || !ts) continue;
        seenTool.add(u.toolCallId);
        sink.tool({ source: id, ts, name });
      }
    }
    flush();
  }
  return { files: sessions.length };
}
