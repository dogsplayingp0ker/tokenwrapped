// Cline family: Cline, Roo Code (a Cline fork) and Kilo Code (a Roo fork). Two task stores per product:
//
// Task folders (every Cline/Roo/Kilo VS Code extension before its rewrite, and the CLIs that ran the extension):
//   <tasks>/<taskId>/ui_messages.json            [{ts, type: "say"|"ask", say, ask, text, modelInfo?}]
//                    api_conversation_history.json  Anthropic-style [{role, content, ts?, modelInfo?}]
//                    history_item.json (Roo/Kilo), task_metadata.json (Cline: model_usage [{ts, model_id}])
//   One `say: "api_req_started"` per model request; its text is JSON {tokensIn, tokensOut, cacheWrites, cacheReads,
//   cost, apiProtocol?}. Cline also folds requests removed by a checkpoint restore into `say: "deleted_api_reqs"`.
//   tokensIn: Cline writes the provider's uncached input. Roo (and Kilo, which merged it) switched on 2025-10-31
//   (RooCodeInc/Roo-Code#8954) to total input including cache for both protocols; before that, "openai"-protocol
//   requests already included cache and "anthropic" ones did not.
//   Prompts: the first `say: "text"` (the task) and every `say: "user_feedback"` (replies typed during the task, subtasks
//   included; a subtask's first message is its parent's brief and is skipped). Roo/Kilo subtasks name their parent in
//   history_item.json / tasks/_index.json; older installs kept that in VS Code's state DB, so a task whose first
//   message equals a parent's `newTask` brief is also taken as that parent's child.
//   Model: the request's own modelInfo (Cline), else the latest model seen at or before it in task_metadata.json,
//   api history modelInfo (Cline) or the <model> line of environment_details (Roo/Kilo).
//   <tasks> is globalStorage/<extension id>/tasks under every VS Code-family user dir (Code, Insiders, VSCodium, Cursor,
//   Windsurf, Trae, Kiro, Positron, ..., remote servers, code-server), the extension's customStoragePath setting, and:
//   Cline CLI 1.x/2.x and JetBrains: $CLINE_DATA_DIR (default $CLINE_DIR/data, ~/.cline/data)/tasks
//   Roo CLI (runs the extension):    ~/.vscode-mock/global-storage/tasks
//   Kilo CLI 0.x and JetBrains 5.x:  ~/.kilocode/cli/global/tasks, ~/.kilocode/globalStorage[/kilo code.kilo-code]/tasks
//
// Cline SDK sessions (Cline CLI 3.x, Cline 4.x extension, JetBrains, desktop): $CLINE_SESSION_DATA_DIR
// (default <data dir>/sessions)/<rootId>/<rootId>.json manifest {cwd, model, metadata} and <rootId>.messages.json
// {messages: [{id, role, ts, content, modelInfo: {id}, metrics: {inputTokens, outputTokens, cacheReadTokens,
// cacheWriteTokens}}]}; subagents and team members write <agentId>[__<teamTaskId>].messages.json in the same folder.
// metrics.inputTokens includes cache. Typed prompts are wrapped in <user_input mode="…"> or <user_command slash="…">.
// A resumed pre-SDK task becomes an SDK session with the same id whose messages start with copies of the old ones
// (the last copy stamped with the old task's totals), ending at a "legacy conversation" warning: skipped when that
// task's folder was read. Sessions imported from Claude Code / Codex / OpenCode (metadata.importedFrom) only count
// turns after the import. The manifest's running usage total covers turns no longer in the transcript; any excess
// over the messages is emitted as one extra usage record.
//
// Kilo Code 7.x (extension and CLI) is an OpenCode fork: ~/.local/share/kilo/kilo*.db, read by opencode.js.
// Format verified live against Cline CLI 3.0.76, Roo CLI 0.1.17 and Kilo CLI 7.8.40; extension task folders share the
// CLIs' format (Roo CLI runs the Roo extension), checked against Cline 3.40 and kilocode-legacy 5.16 source.
import fs from "node:fs";
import path from "node:path";
import { HOME, tryJSON, num } from "../util.js";
import { opencodeCollector, xdgLayout } from "./opencode.js";

export const id = "cline";
export const label = "Cline";

const readJSON = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
const subdirs = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return []; } };
const isDir = (dir) => { try { return fs.statSync(dir).isDirectory(); } catch { return false; } };
const textOf = (content) => typeof content === "string" ? content
  : Array.isArray(content) ? content.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n") : "";

/** Every VS Code-family "User" dir: each app folder under the OS config roots, remote servers and code-server. */
function userDirs() {
  const roots = new Set([
    path.join(HOME, "Library", "Application Support"),
    process.env.XDG_CONFIG_HOME || path.join(HOME, ".config"),
    process.env.APPDATA || path.join(HOME, "AppData", "Roaming"),
  ]);
  const out = [];
  for (const root of roots) for (const app of subdirs(root)) out.push(path.join(root, app, "User"));
  for (const d of subdirs(HOME)) if (/^\.[\w.-]+-server(-insiders)?$/.test(d)) out.push(path.join(HOME, d, "data", "User"));
  out.push(path.join(process.env.XDG_DATA_HOME || path.join(HOME, ".local", "share"), "code-server", "User"));
  return out;
}

/** "<prefix>.customStoragePath" from a JSONC settings.json. */
function customStorage(settingsFile, prefix) {
  let text;
  try { text = fs.readFileSync(settingsFile, "utf8"); } catch { return null; }
  const m = new RegExp(`"${prefix.replace(/[.-]/g, "\\$&")}\\.customStoragePath"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(text);
  return m?.[1] ? tryJSON(`"${m[1]}"`) : null;
}

const clineDataDir = () => process.env.CLINE_DATA_DIR?.trim()
  || path.join(process.env.CLINE_DIR?.trim() || path.join(HOME, ".cline"), "data");

const PRODUCTS = {
  cline: {
    exts: ["saoudrizwan.claude-dev"], settings: [], totalInputSince: Infinity,
    extra: () => [path.join(clineDataDir(), "tasks")],
  },
  "roo-code": {
    exts: ["rooveterinaryinc.roo-cline", "rooveterinaryinc.roo-code-nightly"], settings: ["roo-cline", "roo-code-nightly"],
    totalInputSince: Date.UTC(2025, 9, 31), extra: () => [path.join(HOME, ".vscode-mock", "global-storage", "tasks")],
  },
  "kilo-code": {
    exts: ["kilocode.kilo-code"], settings: ["kilo-code"], totalInputSince: Date.UTC(2025, 9, 31),
    extra: () => ["cli/global", "globalStorage", "globalStorage/kilo code.kilo-code"].map((d) => path.join(HOME, ".kilocode", d, "tasks")),
  },
};

function taskRoots(p) {
  const out = [];
  for (const user of userDirs()) {
    for (const ext of p.exts) out.push(path.join(user, "globalStorage", ext, "tasks"));
    for (const prefix of p.settings) {
      const custom = customStorage(path.join(user, "settings.json"), prefix);
      if (custom) out.push(path.join(custom, "tasks"));
    }
  }
  out.push(...p.extra());
  return [...new Set(out)].filter(isDir);
}

// Tool names of the XML tool-call era (before native tool calling), for assistant turns with no tool_use blocks.
const XML_TOOLS = new Set(("execute_command read_file write_to_file replace_in_file apply_diff insert_content search_and_replace "
  + "search_replace edit_file fast_edit_file apply_patch delete_file search_files list_files list_code_definition_names "
  + "codebase_search browser_action use_mcp_tool access_mcp_resource load_mcp_documentation ask_followup_question "
  + "attempt_completion plan_mode_respond act_mode_respond new_task switch_mode fetch_instructions update_todo_list "
  + "run_slash_command new_rule report_bug condense summarize_task web_fetch web_search generate_image").split(" "));
const XML_TOOL_RE = /(?:^|\n)\s*<([a-z_]+)>/g;
const CWD_RE = /# Current (?:Workspace|Working) Directory \(([^)\n]+)\) Files/;

function readTask(dir) {
  const ui = readJSON(path.join(dir, "ui_messages.json"));
  if (!Array.isArray(ui)) return null;
  const t = { id: path.basename(dir), reqs: [], prompts: [], briefs: [], models: [], tools: [], first: null, cwd: null,
    hist: readJSON(path.join(dir, "history_item.json")) };
  for (const m of ui) {
    if (!m || typeof m.ts !== "number") continue;
    if (m.modelInfo?.modelId) t.models.push([m.ts, m.modelInfo.modelId]);
    if (m.type === "say") {
      if (m.say === "api_req_started" || m.say === "deleted_api_reqs") {
        const r = tryJSON(m.text);
        if (r && typeof r === "object") t.reqs.push({ ...r, ts: m.ts, model: m.modelInfo?.modelId });
      } else if (m.say === "user_feedback" || (m.say === "text" && t.first == null && !t.reqs.length)) {
        const task = m.say === "text";
        if (task) t.first = String(m.text ?? "").trim();
        if (typeof m.text === "string" && m.text.trim()) t.prompts.push({ ts: m.ts, text: m.text.trim(), task });
      }
    } else if (m.ask === "tool") {
      const r = tryJSON(m.text);
      if (r?.tool === "newTask" && typeof r.content === "string" && r.content.trim()) t.briefs.push(r.content.trim());
    }
  }
  for (const u of readJSON(path.join(dir, "task_metadata.json"))?.model_usage ?? []) {
    if (u?.model_id) t.models.push([num(u.ts), u.model_id]);
  }
  const api = readJSON(path.join(dir, "api_conversation_history.json"));
  if (Array.isArray(api)) {
    const reqTs = t.reqs.filter((r) => num(r.tokensIn) + num(r.tokensOut) > 0).map((r) => r.ts);
    let turn = 0;
    const xml = !api.some((m) => m?.role === "assistant" && Array.isArray(m.content) && m.content.some((b) => b?.type === "tool_use"));
    for (const m of api) {
      if (m?.role === "user") {
        const text = textOf(m.content);
        const model = /<model>([^<\n]+)<\/model>/.exec(text)?.[1];
        if (model) t.models.push([num(m.ts), model.trim()]);
        if (!t.cwd) { const cwd = CWD_RE.exec(text)?.[1]; if (cwd && !cwd.startsWith("Primary:")) t.cwd = cwd; }
      } else if (m?.role === "assistant") {
        const ts = num(m.ts) || reqTs[Math.min(turn, reqTs.length - 1)] || ui[0]?.ts;
        turn++;
        if (m.modelInfo?.modelId) t.models.push([ts, m.modelInfo.modelId]);
        if (Array.isArray(m.content) && !xml) {
          for (const b of m.content) if (b?.type === "tool_use" && b.name) t.tools.push({ ts, name: b.name });
        } else if (xml) {
          for (const [, name] of textOf(m.content).matchAll(XML_TOOL_RE)) if (XML_TOOLS.has(name)) t.tools.push({ ts, name });
        }
      }
    }
  }
  t.models.sort((a, b) => a[0] - b[0]);
  return t;
}

function modelAt(t, ts) {
  let model = t.models[0]?.[1];
  for (const [at, m] of t.models) { if (at > ts) break; model = m; }
  return model || t.hist?.modelId || "unknown";
}

/** Task folders of one product -> sink. Returns the task ids read and the folder count. */
function readTasks(source, product, sink) {
  const p = PRODUCTS[product];
  const tasks = new Map();   // id -> task (first copy wins when two roots hold the same task)
  const hist = new Map();    // id -> history item
  for (const root of taskRoots(p)) {
    for (const e of readJSON(path.join(root, "_index.json"))?.entries ?? []) if (e?.id) hist.set(e.id, { ...e, ...hist.get(e.id) });
    const history = readJSON(path.join(root, "..", "state", "taskHistory.json"));
    if (Array.isArray(history)) for (const e of history) if (e?.id) hist.set(e.id, { ...e, ...hist.get(e.id) });
    for (const name of subdirs(root)) {
      if (tasks.has(name)) continue;
      const t = readTask(path.join(root, name));
      if (!t) continue;
      tasks.set(t.id, t);
      if (t.hist?.id) hist.set(t.id, { ...hist.get(t.id), ...t.hist });
    }
  }
  const briefParent = new Map();
  for (const t of tasks.values()) for (const b of t.briefs) if (!briefParent.has(b)) briefParent.set(b, t.id);
  const parentOf = (tid) => {
    const h = hist.get(tid);
    const parent = h?.parentTaskId || briefParent.get(tasks.get(tid)?.first);
    return parent && parent !== tid ? parent : null;
  };
  const rootOf = (tid) => {
    const r = hist.get(tid)?.rootTaskId;
    if (r) return r;
    let cur = tid;
    for (let hops = 0, up; hops < 50 && (up = parentOf(cur)); hops++) cur = up;
    return cur;
  };
  const cwdOf = (tid) => hist.get(tid)?.workspace || hist.get(tid)?.cwdOnTaskInitialization || tasks.get(tid)?.cwd || null;

  for (const t of tasks.values()) {
    t.hist = hist.get(t.id);
    const session = rootOf(t.id);
    const cwd = cwdOf(t.id) || cwdOf(session);
    for (const r of t.reqs) {
      const cacheRead = num(r.cacheReads), cacheWrite = num(r.cacheWrites), output = num(r.tokensOut);
      let input = num(r.tokensIn);
      if (r.apiProtocol === "openai" || (r.apiProtocol === "anthropic" && r.ts >= p.totalInputSince && input >= cacheRead + cacheWrite))
        input = Math.max(0, input - cacheRead - cacheWrite);
      if (input + cacheRead + cacheWrite + output === 0) continue;
      sink.usage({ source, ts: r.ts, model: r.model || modelAt(t, r.ts), session, cwd, input, cacheRead, cacheWrite, output });
    }
    for (const tool of t.tools) sink.tool({ source, ts: tool.ts, name: tool.name });
    for (const pr of t.prompts) {
      if (pr.task && session !== t.id) continue;  // a subtask's first message is its parent's brief
      sink.prompt({ source, ts: pr.ts, session, cwd, text: pr.text });
    }
  }
  return { ids: new Set(tasks.keys()), files: tasks.size };
}

const LEGACY_RESUME = "Warning: this is a legacy conversation";

function sdkPrompt(text) {
  const cmd = /<user_command\b[^>]*\bslash="([^"]+)"[^>]*>([\s\S]*?)<\/user_command>/.exec(text);
  if (cmd) return `/${cmd[1]} ${cmd[2].trim()}`.trim();
  return /<user_input\b[^>]*>([\s\S]*?)<\/user_input>/.exec(text)?.[1].trim() || null;
}

/** Cline SDK session folders -> sink. `legacyIds`: task folders already read, whose copies are skipped. */
function readSdkSessions(source, legacyIds, sink) {
  const dir = process.env.CLINE_SESSION_DATA_DIR?.trim() || path.join(clineDataDir(), "sessions");
  let files = 0;
  for (const sid of subdirs(dir)) {
    const sdir = path.join(dir, sid);
    const man = readJSON(path.join(sdir, `${sid}.json`)) || {};
    const meta = man.metadata || {};
    const cwd = man.cwd || man.workspace_root || null;
    const fallbackTs = Date.parse(man.started_at) || 0;
    const importedAt = meta.importedFrom ? Date.parse(meta.importedFrom.importedAt) || Infinity
      : meta.sessionHistoryOrigin?.mode === "import" ? Infinity : 0;
    const migrated = legacyIds.has(sid);
    let names = [];
    try { names = fs.readdirSync(sdir).filter((n) => n.endsWith(".messages.json")); } catch {}
    const sum = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
    let lastTs = fallbackTs;
    for (const name of names) {
      const doc = readJSON(path.join(sdir, name));
      const msgs = Array.isArray(doc?.messages) ? doc.messages : Array.isArray(doc) ? doc : null;
      if (!msgs) continue;
      files++;
      const lead = name === `${sid}.messages.json`;
      let start = 0;
      if (lead && migrated) start = msgs.findIndex((m) => m?.role === "user" && textOf(m.content).includes(LEGACY_RESUME)) + 1;
      for (const m of msgs.slice(start)) {
        const ts = num(m?.ts) || fallbackTs;
        if (!ts || ts <= importedAt) continue;
        lastTs = Math.max(lastTs, ts);
        if (m.role === "assistant") {
          const x = m.metrics;
          if (x) {
            const cacheRead = num(x.cacheReadTokens), cacheWrite = num(x.cacheWriteTokens), output = num(x.outputTokens);
            const input = Math.max(0, num(x.inputTokens) - cacheRead - cacheWrite);
            if (input + cacheRead + cacheWrite + output > 0) {
              sink.usage({ source, ts, model: m.modelInfo?.id || man.model, session: sid, cwd, input, cacheRead, cacheWrite, output });
              sum.input += input; sum.cacheRead += cacheRead; sum.cacheWrite += cacheWrite; sum.output += output;
            }
          }
          if (Array.isArray(m.content)) for (const b of m.content) if (b?.type === "tool_use" && b.name) sink.tool({ source, ts, name: b.name });
        } else if (lead && m.role === "user") {
          const text = sdkPrompt(textOf(m.content));
          if (text) sink.prompt({ source, ts, session: sid, cwd, text });
        }
      }
    }
    const agg = meta.aggregateUsage || meta.usage;
    if (agg && !importedAt && !migrated) {
      const cacheRead = num(agg.cacheReadTokens), cacheWrite = num(agg.cacheWriteTokens);
      const rest = {
        input: Math.max(0, num(agg.inputTokens) - cacheRead - cacheWrite) - sum.input, cacheRead: cacheRead - sum.cacheRead,
        cacheWrite: cacheWrite - sum.cacheWrite, output: num(agg.outputTokens) - sum.output,
      };
      for (const k in rest) rest[k] = Math.max(0, rest[k]);
      if (rest.input + rest.cacheRead + rest.cacheWrite + rest.output > 0 && lastTs)
        sink.usage({ source, ts: Date.parse(man.ended_at) || lastTs, model: man.model, session: sid, cwd, ...rest });
    }
  }
  return files;
}

export async function collect(sink) {
  const legacy = readTasks(id, "cline", sink);
  return { files: legacy.files + readSdkSessions(id, legacy.ids, sink) };
}

export const roo = {
  id: "roo-code", label: "Roo Code",
  collect: async (sink) => ({ files: readTasks("roo-code", "roo-code", sink).files }),
};

// Kilo 7.x: kilo.db on release builds, kilo-<channel>.db (or an older opencode-<channel>.db) otherwise; KILO_DB overrides.
const kiloDb = opencodeCollector("kilo-code", () => {
  const layout = xdgLayout("kilo", /^(kilo|opencode)(-[\w.-]+)?\.db$/);
  const env = process.env.KILO_DB?.trim();
  if (env && env !== ":memory:") layout.dbs = [...new Set([...layout.dbs, path.isAbsolute(env) ? env : path.join(layout.base, env)])];
  return layout;
});

export const kilo = {
  id: "kilo-code", label: "Kilo Code",
  collect: async (sink) => ({ files: readTasks("kilo-code", "kilo-code", sink).files + (await kiloDb(sink)).files }),
};
