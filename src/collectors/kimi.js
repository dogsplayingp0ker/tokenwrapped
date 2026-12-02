// Kimi Code by Moonshot AI: two generations of the CLI, both read.
//  Kimi Code CLI (TypeScript, current): $KIMI_CODE_HOME or ~/.kimi-code (same on every OS)
//    sessions/<workspaceId>/<sessionId>/state.json  { id, cwd, createdAt, custom }
//    sessions/<workspaceId>/<sessionId>/agents/<agentId>/wire.jsonl — main agent plus one dir per subagent.
//      usage.record { agentId, model: <config alias>, usage: { inputOther, inputCacheRead, inputCacheCreation, output },
//        usageScope: turn|session|prediction, time } — one per LLM call (inputOther excludes cache reads and writes).
//      turn.ended { modelSteps: [{ model, role: "step" }] } names the real model behind each turn-scope call.
//      turn.prompt { origin: { kind: "user" }, input: [{ type: "text", text }] } is a typed prompt.
//      context.append_loop_event { event: { type: "tool.call", name, uuid } } is a tool call.
//    A fork copies the source's wire files whole, so records are deduped by content. Sessions imported from
//    Kimi CLI (state.custom.imported_from_kimi_cli) replay its history with import-time stamps; those are skipped
//    when the original Kimi CLI session is read too.
//  Kimi CLI (Python, `kimi-cli`, unmaintained since 1.52): $KIMI_SHARE_DIR or ~/.kimi
//    sessions/<md5(workDir)>/<uuid>/wire.jsonl (+ imported_sessions/<uuid>/); kimi.json maps work dirs.
//      { timestamp: <s>, message: { type, payload } }: TurnBegin { user_input }, ToolCall { id, function: { name } },
//      StatusUpdate { token_usage: { input_other, input_cache_read, input_cache_creation, output }, message_id }
//      per LLM step; SubagentEvent { event } nests a subagent's messages (also mirrored in subagents/<id>/wire.jsonl,
//      which is skipped). The wire never names the model: the configured default_model is used.
// Format verified against Kimi Code CLI 2.8.1 and Kimi CLI 1.51.0 (live runs) and their source.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { HOME, walk, lines, tryJSON, num } from "../util.js";

export const id = "kimi";
export const label = "Kimi Code";

const readJSON = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
const listDirs = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name)); } catch { return []; } };
const textOf = (v) => (typeof v === "string" ? v : Array.isArray(v) ? v.map((p) => (p?.type === "text" ? p.text || "" : "")).join("\n") : "").trim();

export async function collect(sink) {
  const seen = new Set();        // usage/prompt/tool keys shared by forks, imports and mirrored subagent logs
  const once = (key) => (seen.has(key) ? false : (seen.add(key), true));
  const legacy = await collectKimiCli(sink, once);
  const files = await collectKimiCode(sink, once, legacy.sessions);
  return { files: files + legacy.files };
}

// ---------------- Kimi Code CLI ----------------
async function collectKimiCode(sink, once, legacySessions) {
  const base = process.env.KIMI_CODE_HOME || path.join(HOME, ".kimi-code");
  const sessions = listDirs(path.join(base, "sessions")).flatMap(listDirs)
    .map((dir) => ({ dir, state: readJSON(path.join(dir, "state.json")) || {} }))
    .sort((a, b) => num(a.state.createdAt) - num(b.state.createdAt)); // a fork's source first, so it keeps its records
  let files = 0;
  for (const { dir, state } of sessions) {
    const session = state.id || path.basename(dir);
    const cwd = state.cwd || null;
    const custom = state.custom || {};
    const importedBefore = custom.imported_from_kimi_cli && legacySessions.has(custom.kimi_cli_session_id) ? Date.parse(custom.imported_at) || 0 : 0;
    for (const file of walk(path.join(dir, "agents"), (n) => n === "wire.jsonl")) {
      files++;
      const aliasModel = new Map();
      let pending = [];            // turn-scope usage awaiting its turn.ended for the real model name
      const emit = (rec, model) => {
        const u = rec.usage;
        sink.usage({ source: id, ts: rec.time, model: model || aliasModel.get(rec.model) || rec.model, session, cwd,
          input: num(u.inputOther), cacheRead: num(u.inputCacheRead), cacheWrite: num(u.inputCacheCreation), output: num(u.output) });
      };
      for await (const line of lines(file)) {
        const r = tryJSON(line);
        if (!r || !num(r.time) || r.time < importedBefore) continue;
        if (r.type === "usage.record" && r.usage) {
          const u = r.usage;
          if (!once(`u|${r.time}|${r.agentId}|${r.model}|${u.inputOther}|${u.inputCacheRead}|${u.inputCacheCreation}|${u.output}`)) continue;
          if (r.usageScope === "turn") pending.push(r); else emit(r);
        } else if (r.type === "turn.ended") {
          const steps = (r.modelSteps || []).filter((s) => s.role === "step");
          pending.forEach((rec, i) => {
            const model = steps[i]?.model;
            if (model) aliasModel.set(rec.model, model);
            emit(rec, model);
          });
          pending = [];
        } else if (r.type === "turn.prompt" && r.agentId === "main" && r.origin?.kind === "user") {
          const text = textOf(r.input);
          if (text && once(`p|${r.promptId || `${session}|${r.time}`}`)) sink.prompt({ source: id, ts: r.time, session, cwd, text });
        } else if (r.type === "context.append_loop_event" && r.event?.type === "tool.call" && r.event.name) {
          if (once(`t|${r.event.uuid || r.event.toolCallId || `${r.time}|${r.event.name}`}`)) sink.tool({ source: id, ts: r.time, name: r.event.name });
        }
      }
      for (const rec of pending) emit(rec);
    }
  }
  return files;
}

// ---------------- Kimi CLI (legacy) ----------------
/** default_model from config.toml, resolved through its [models.<alias>] table. */
function defaultModel(base) {
  let toml;
  try { toml = fs.readFileSync(path.join(base, "config.toml"), "utf8"); } catch { return "kimi"; }
  const alias = toml.match(/^\s*default_model\s*=\s*"([^"]+)"/m)?.[1];
  if (!alias) return "kimi";
  const esc = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const section = toml.split(/^\s*\[/m).find((s) => new RegExp(`^models\\.(?:"${esc}"|${esc})\\]`).test(s));
  return section?.match(/^\s*model\s*=\s*"([^"]+)"/m)?.[1] || alias;
}

async function collectKimiCli(sink, once) {
  const base = process.env.KIMI_SHARE_DIR || path.join(HOME, ".kimi");
  const cwdOf = new Map();
  for (const wd of readJSON(path.join(base, "kimi.json"))?.work_dirs || []) {
    if (typeof wd?.path !== "string") continue;
    const hash = createHash("md5").update(wd.path, "utf8").digest("hex");
    cwdOf.set(!wd.kaos || wd.kaos === "local" ? hash : `${wd.kaos}_${hash}`, wd.path);
  }
  const model = defaultModel(base);
  const dirs = [
    ...listDirs(path.join(base, "sessions")).flatMap((wd) => listDirs(wd).map((dir) => ({ dir, cwd: cwdOf.get(path.basename(wd)) || null }))),
    ...listDirs(path.join(base, "imported_sessions")).map((dir) => ({ dir, cwd: null })),
  ];
  const sessions = new Set();
  let files = 0;
  for (const { dir, cwd } of dirs) {
    const file = path.join(dir, "wire.jsonl");
    if (!fs.existsSync(file)) continue;
    files++;
    const session = path.basename(dir);
    sessions.add(session);
    const handle = (msg, ts, nested) => {
      const p = msg?.payload;
      if (!p) return;
      if (msg.type === "SubagentEvent") return handle(p.event, ts, true);
      if (msg.type === "TurnBegin" && !nested) {
        const text = textOf(p.user_input);
        if (text && once(`lp|${ts}|${text}`)) sink.prompt({ source: id, ts, session, cwd, text });
      } else if (msg.type === "ToolCall" && p.function?.name) {
        if (once(`lt|${p.id || `${session}|${ts}`}`)) sink.tool({ source: id, ts, name: p.function.name });
      } else if (msg.type === "StatusUpdate" && p.token_usage) {
        const u = p.token_usage;
        if (!once(`lu|${p.message_id || `${ts}|${u.input_other}|${u.output}`}`)) return;
        sink.usage({ source: id, ts, model, session, cwd,
          input: num(u.input_other), cacheRead: num(u.input_cache_read), cacheWrite: num(u.input_cache_creation), output: num(u.output) });
      }
    };
    for await (const line of lines(file)) {
      const r = tryJSON(line);
      const ts = num(r?.timestamp) * 1000;
      if (ts) handle(r.message, ts, false);
    }
  }
  return { files, sessions };
}
