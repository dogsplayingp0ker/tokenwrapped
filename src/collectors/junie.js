// Junie CLI (JetBrains): $JUNIE_HOME (default ~/.junie; %USERPROFILE%\.junie on Windows)/sessions/
//   index.jsonl                   {sessionId, createdAt, updatedAt (ms), projectDir, taskName} per session
//   <sessionId>/events.jsonl      UI event stream, no timestamps
//   <sessionId>/state.json        latest agent state (headless runs keep their task text only here)
// - {kind: "SessionA2uxEvent", event: {agentEvent: {kind: "LlmResponseMetadataEvent", modelUsage: [{model,
//   inputTokens, cacheInputTokens, cacheCreateTokens, outputTokens}]}}}: one per model call, the main agent's and
//   Junie's own side calls (titles, summaries). inputTokens excludes cache reads and writes.
// - {kind: "UserPromptEvent", requestId: "prompt-YYMMDD-HHMMSS-xxxx", prompt}: a prompt typed in the TUI; the id
//   holds its local time. Headless runs (`junie "task"`) record none; their prompts come from state.json instead.
// - Tool steps arrive as repeated *BlockUpdatedEvent updates sharing a stepId; one step is one tool call.
// Events carry no time, so a session's usage is dated by the latest prompt before it, else the session start.
import fs from "node:fs";
import path from "node:path";
import { HOME, lines, tryJSON, num } from "../util.js";

export const id = "junie";
export const label = "Junie";

const TOOL_BLOCKS = {
  TerminalBlockUpdatedEvent: "terminal", ToolBlockUpdatedEvent: "tool", ViewFilesBlockUpdatedEvent: "view_files",
  FileChangesBlockUpdatedEvent: "edit", McpBlockUpdatedEvent: "mcp", TestRunBlockUpdatedEvent: "test_run",
  CustomAgentBlockUpdatedEvent: "subagent",
};

/** "prompt-261202-124343-1jdt" / "session-261202-124005-1wr7" -> local time (Junie formats LocalDateTime.now()). */
function idTime(s) {
  const m = /-(\d{2})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-/.exec(s || "");
  return m ? new Date(2000 + +m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : 0;
}

/** Prompts of a headless session, oldest first, from the agent state blob. */
function statePrompts(file) {
  let blob;
  try { blob = tryJSON(tryJSON(fs.readFileSync(file, "utf8"))?.event?.agentEvent?.blob); } catch { return []; }
  const issue = blob?.lastAgentState?.issue;
  const texts = (blob?.previousPromptDescriptions || []).map((d) => String(d).replace(/^## [^\n]*\n/, ""));
  if (typeof issue?.description === "string") texts.push(issue.description);
  const last = Date.parse(String(issue?.startDateTime || "").replace(" ", "T")) || 0;
  return texts.map((t, i) => ({ text: t.trim(), ts: i === texts.length - 1 ? last : 0 })).filter((p) => p.text);
}

export async function collect(sink) {
  const root = path.join(process.env.JUNIE_HOME || path.join(HOME, ".junie"), "sessions");
  const index = new Map();
  try {
    for await (const line of lines(path.join(root, "index.jsonl"))) {
      const r = tryJSON(line);
      if (r?.sessionId) index.set(r.sessionId, r);
    }
  } catch {}
  let dirs = [];
  try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch {}

  let files = 0;
  for (const session of dirs) {
    const events = path.join(root, session, "events.jsonl");
    if (!fs.existsSync(events)) continue;
    files++;
    const meta = index.get(session) || {};
    const start = num(meta.createdAt) || idTime(session);
    const cwd = meta.projectDir || null;
    let ts = start, typed = false;
    const steps = new Map(); // stepId -> [ts, name]
    for await (const line of lines(events)) {
      const e = tryJSON(line);
      if (!e) continue;
      if (e.kind === "UserPromptEvent") {
        ts = idTime(e.requestId) || ts;
        typed = true;
        const text = typeof e.prompt === "string" ? e.prompt.trim() : "";
        if (text) sink.prompt({ source: id, ts, session, cwd, text });
        continue;
      }
      const a = e.kind === "SessionA2uxEvent" && e.event?.agentEvent;
      if (!a) continue;
      if (a.kind === "LlmResponseMetadataEvent") {
        for (const u of a.modelUsage || []) {
          sink.usage({
            source: id, ts, model: u.model || null, session, cwd,
            input: num(u.inputTokens), cacheRead: num(u.cacheInputTokens), cacheWrite: num(u.cacheCreateTokens), output: num(u.outputTokens),
          });
        }
      } else if (TOOL_BLOCKS[a.kind] && a.stepId) {
        const prev = steps.get(a.stepId);
        // a generic ToolBlock is often followed by a specific block for the same step
        if (!prev || prev[1] === "tool") steps.set(a.stepId, [prev?.[0] ?? ts, TOOL_BLOCKS[a.kind]]);
      }
    }
    for (const [stepTs, name] of steps.values()) sink.tool({ source: id, ts: stepTs, name });
    if (!typed) {
      for (const p of statePrompts(path.join(root, session, "state.json"))) {
        sink.prompt({ source: id, ts: p.ts || start, session, cwd, text: p.text });
      }
    }
  }
  return { files };
}
