// GitHub Copilot CLI (`copilot`). Data dir: $COPILOT_HOME or ~/.copilot (same on every OS).
//  session-state/<sessionId>/events.jsonl — one event per line { type, id, timestamp, data }:
//    session.start { sessionId, context: { cwd } }; user.message { content, source } — typed prompts carry no
//    `source` (subagent briefs are "agent-<id>", skill injections "skill-<name>"); tool.execution_start { toolName,
//    toolCallId }. Subagents run inline: their events land in the parent's file.
//    Tokens: session.usage_record { usage: { model, inputTokens (incl. cache), cacheReadTokens, cacheWriteTokens,
//      outputTokens (incl. reasoning), accounting: { usageId } } }, one per API call (recent versions).
//      session.shutdown { modelMetrics: { <model>: { usage: {...same fields} } } } is the running session total
//      written at each exit (since 0.0.422); stretches of a session without usage records are credited the
//      difference between consecutive shutdowns. Before 0.0.422 no token counts were written at all.
//  history-session-state/session_<id>_<ms>.json (first releases, also under $XDG_STATE_HOME/.copilot):
//    { sessionId, startTime, chatMessages: [{ role, content, tool_calls }] } — prompts and tool calls only.
// Format verified against Copilot CLI 1.0.118 and 1.0.40 (live runs with a BYOK Anthropic provider) and the
// bundled session-events schema; the history-session-state format from the 0.0.330 bundle (no live run).
import fs from "node:fs";
import path from "node:path";
import { HOME, lines, tryJSON, num } from "../util.js";

export const id = "copilot";
export const label = "Copilot CLI";

const listDirs = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name)); } catch { return []; } };
const textOf = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => (typeof p === "string" ? p : p?.text || "")).join("\n") : "").trim();

/** One API call's (or a stretch's) usage in tokenwrapped's split; inputTokens includes cache reads and writes. */
function split(u) {
  const input = num(u.inputTokens), cacheRead = num(u.cacheReadTokens), cacheWrite = num(u.cacheWriteTokens);
  return { input: input >= cacheRead + cacheWrite ? input - cacheRead - cacheWrite : input, cacheRead, cacheWrite, output: num(u.outputTokens) };
}

export async function collect(sink) {
  const base = process.env.COPILOT_HOME || path.join(HOME, ".copilot");
  const seen = new Set();        // event ids: a forked session starts with a copy of its source's events
  const sessions = new Set();
  let files = 0;
  // oldest first, so the session a fork copied from keeps the copied events (workspace.yaml: created_at: <iso>)
  const created = (dir) => { try { return Date.parse(fs.readFileSync(path.join(dir, "workspace.yaml"), "utf8").match(/^created_at:\s*(\S+)/m)?.[1]) || 0; } catch { return 0; } };
  const dirs = listDirs(path.join(base, "session-state")).map((dir) => [created(dir), dir]).sort((a, b) => a[0] - b[0]).map(([, dir]) => dir);
  for (const dir of dirs) {
    const file = path.join(dir, "events.jsonl");
    if (!fs.existsSync(file)) continue;
    files++;
    const session = path.basename(dir); // a fork's copied session.start still names its source
    let cwd = null;
    sessions.add(session);
    let prevTotals = {};           // model -> usage at the previous shutdown
    let segmentHasRecords = false; // usage records since the previous shutdown
    for await (const line of lines(file)) {
      const e = tryJSON(line);
      const ts = Date.parse(e?.timestamp);
      if (!ts || !e.data) continue;
      const d = e.data;
      if (e.type === "session.start") cwd = d.context?.cwd || cwd;
      if (e.type === "session.resume" || e.type === "session.context_changed") cwd = d.context?.cwd || d.cwd || cwd;
      if (e.type === "session.usage_record") segmentHasRecords = true;
      if (e.type === "session.shutdown") {
        // shutdown totals are cumulative even when copied by a fork, so diff them before deduping
        const totals = Object.fromEntries(Object.entries(d.modelMetrics || {}).map(([m, v]) => [m, split(v?.usage || {})]));
        if (!segmentHasRecords && !seen.has(e.id)) {
          for (const [model, cur] of Object.entries(totals)) {
            const prev = prevTotals[model] || {};
            const reset = Object.keys(cur).some((k) => cur[k] < num(prev[k]));
            const delta = Object.fromEntries(Object.entries(cur).map(([k, v]) => [k, reset ? v : v - num(prev[k])]));
            if (delta.input + delta.cacheRead + delta.cacheWrite + delta.output > 0) sink.usage({ source: id, ts, model, session, cwd, ...delta });
          }
        }
        prevTotals = totals;
        segmentHasRecords = false;
      }
      if (e.id && (seen.has(e.id) || !seen.add(e.id))) continue;
      if (e.type === "session.usage_record" && d.usage) {
        const u = d.usage;
        if (u.accounting?.usageId && (seen.has(`u|${u.accounting.usageId}`) || !seen.add(`u|${u.accounting.usageId}`))) continue;
        sink.usage({ source: id, ts, model: u.model || "unknown", session, cwd, ...split(u) });
      } else if (e.type === "user.message" && !d.source && !d.agentAuthored && !d.isAutopilotContinuation) {
        const text = textOf(d.content);
        if (text) sink.prompt({ source: id, ts, session, cwd, text });
      } else if (e.type === "tool.execution_start" && d.toolName) {
        sink.tool({ source: id, ts, name: d.toolName });
      }
    }
  }
  files += await collectHistory(sink, base, sessions);
  return { files };
}

/** First-release history files; skipped when the same session also exists in session-state. */
async function collectHistory(sink, base, sessions) {
  const dirs = [path.join(base, "history-session-state")];
  if (process.env.XDG_STATE_HOME) dirs.push(path.join(process.env.XDG_STATE_HOME, ".copilot", "history-session-state"));
  let files = 0;
  for (const dir of new Set(dirs)) {
    let names;
    try { names = fs.readdirSync(dir).filter((n) => /^session_.+_\d+\.json$/.test(n)); } catch { continue; }
    for (const name of names) {
      let h;
      try { h = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")); } catch { continue; }
      const session = h?.sessionId;
      const ts = Date.parse(h?.startTime) || +name.match(/_(\d+)\.json$/)[1];
      if (!session || sessions.has(session) || !Array.isArray(h.chatMessages)) continue;
      sessions.add(session);
      files++;
      for (const m of h.chatMessages) {
        if (m?.role === "user") {
          // chatMessages hold what the model saw, so drop leading injected blocks like <current_datetime>…</current_datetime>
          const text = textOf(m.content).replace(/^(?:\s*<([a-z_]+)>[\s\S]*?<\/\1>)+\s*/, "");
          if (text) sink.prompt({ source: id, ts, session, cwd: null, text });
        } else if (m?.role === "assistant") {
          for (const tc of m.tool_calls || []) if (tc?.function?.name) sink.tool({ source: id, ts, name: tc.function.name });
        }
      }
    }
  }
  return files;
}
