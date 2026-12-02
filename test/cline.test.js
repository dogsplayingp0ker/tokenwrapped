// node --test test/
// Fixture-based check of the Cline / Roo Code / Kilo Code readers. The Cline SDK sessions, Roo CLI tasks and kilo.db
// rows are trimmed copies of real lab runs (Cline CLI 3.0.76, Roo CLI 0.1.17, Kilo CLI 7.8.40: token numbers, ids and
// layout kept, message bodies cut). The pre-SDK Cline task, the migrated/imported SDK sessions, the 2025 Roo tasks and
// the Kilo CLI 0.x task are built from the harnesses' source. Runs against a fake HOME, never the real one.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "tw-cline-"));
const put = (rel, data) => {
  const f = path.join(home, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, typeof data === "string" ? data : JSON.stringify(data));
};
const J = JSON.stringify;
const text = (t) => ({ type: "text", text: t });
const toolUse = (...names) => names.map((name, i) => ({ type: "tool_use", id: `toolu_${name}_${i}`, name, input: {} }));

// --- Cline SDK sessions (~/.cline/data/sessions) --------------------------------------------------------------------
const sdk = "1796214647505_caax4", spawn = "1796214686825_wdsb8";
const sessions = ".cline/data/sessions";
const metrics = (inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens) => ({ inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens });
const asst = (id, ts, m, ...tools) => ({ id, role: "assistant", ts, content: [text("…"), ...toolUse(...tools)],
  modelInfo: { id: "claude-haiku-5-5", provider: "anthropic" }, metrics: m });
const user = (id, ts, t, extra = {}) => ({ id, role: "user", ts, content: [text(t)], ...extra });
const manifest = (sid, metadata, extra = {}) => ({ version: 1, session_id: sid, source: "cli", started_at: new Date(1796214647507).toISOString(),
  provider: "anthropic", model: "claude-haiku-5-5", cwd: "/lab/work/cline", workspace_root: "/lab/work/cline", metadata, ...extra });
const usageMeta = (i, o, r, w) => ({ usage: metrics(i, o, r, w), aggregateUsage: metrics(i, o, r, w) });
put(`${sessions}/${sdk}/${sdk}.json`, manifest(sdk, { sessionHistoryOrigin: { mode: "user", version: "3.0.76" }, ...usageMeta(31817, 554, 15571, 15571) }));
put(`${sessions}/${sdk}/${sdk}.messages.json`, { version: 1, agent: "lead", sessionId: sdk, messages: [
  user("785b0d66", 1796214647532, '<user_input mode="yolo">create notes.txt containing hi, then read it back and tell me its contents</user_input>'),
  user("msg_am9Pbv_U", 1796214647534, "[SYSTEM] This run is not complete until you call one of these terminal completion tools: submit_and_exit.", { metadata: { userRunSpan: 0 } }),
  asst("msg_GhkfT5WN", 1796214649191, metrics(4375, 166, 0, 4371), "editor", "read_files"),
  { id: "msg_KKxxoUYB", role: "user", ts: 1796214649197, content: [{ type: "tool_result", tool_use_id: "toolu_editor_0", name: "editor", content: "ok" }] },
  asst("msg_NPrKK4Ek", 1796214650791, metrics(4683, 146, 4371, 0), "submit_and_exit"),
  user("7947418c", 1796214769150, '<user_input mode="act">now append a second line bye to notes.txt</user_input>'),
  asst("msg_HqTky8V_", 1796214770267, metrics(11204, 197, 0, 11200), "editor", "read_files"),
  asst("msg_2Xpnhx8d", 1796214770955, metrics(11555, 45, 11200, 0)),
] });
// a spawn_agent run: the subagent's messages sit beside the lead's, its brief is not a prompt
put(`${sessions}/${spawn}/${spawn}.json`, manifest(spawn, { sessionHistoryOrigin: { mode: "user", version: "3.0.76" }, usage: metrics(21545, 239, 10613, 10613),
  aggregateUsage: metrics(28163, 385, 13819, 13819) }));
put(`${sessions}/${spawn}/${spawn}.messages.json`, { version: 1, agent: "lead", sessionId: spawn, messages: [
  user("93c0599b", 1796214686856, '<user_input mode="act">Use the spawn_agent tool to start one subagent</user_input>'),
  asst("msg_jvYw_DyB", 1796214688025, metrics(10617, 172, 0, 10613), "spawn_agent"),
  asst("msg_y0f2twpg", 1796214690137, metrics(10928, 67, 10613, 0)),
] });
put(`${sessions}/${spawn}/agent_fe027e3e.messages.json`, { version: 1, agent: "subagent", sessionId: `${spawn}__agent_fe027e3e`, messages: [
  user("ea255686", 1796214688035, "List the files in the current directory (/lab/work/cline) and report them."),
  asst("msg_s64VijiO", 1796214688622, metrics(3210, 63, 0, 3206), "run_commands"),
  asst("msg_cXpzb00L", 1796214689399, metrics(3408, 83, 3206, 0)),
] });

// --- pre-SDK Cline task in VS Code's globalStorage, resumed later as an SDK session with the same id ----------------
const legacy = "1764000000000", L = 1764000000000;
const sonnet = { modelId: "claude-sonnet-4-5-20250929", providerId: "anthropic", mode: "act" };
const req = (ts, say, info, extra = {}) => ({ ts, type: "say", say, text: J(info), ...extra });
const gs = "Library/Application Support/Code/User/globalStorage";
put(`${gs}/saoudrizwan.claude-dev/tasks/${legacy}/ui_messages.json`, [
  { ts: L, type: "say", say: "text", text: "add a dark mode toggle", modelInfo: sonnet },
  req(L + 10, "api_req_started", { request: "<task>…", tokensIn: 12, tokensOut: 300, cacheWrites: 8000, cacheReads: 0, cost: 0.03 }, { modelInfo: sonnet }),
  { ts: L + 15, type: "ask", ask: "followup", text: J({ question: "Which color?" }) },
  { ts: L + 20, type: "say", say: "user_feedback", text: "make it blue" },
  req(L + 30, "api_req_started", { tokensIn: 40, tokensOut: 120, cacheWrites: 200, cacheReads: 8000 }, { modelInfo: { modelId: "gpt-5.1", providerId: "openai-native", mode: "act" } }),
  req(L + 40, "deleted_api_reqs", { tokensIn: 5, tokensOut: 50, cacheWrites: 0, cacheReads: 1000, cost: 0.001 }),
]);
put(`${gs}/saoudrizwan.claude-dev/tasks/${legacy}/api_conversation_history.json`, [
  { role: "user", content: [text("<task>\nadd a dark mode toggle\n</task>"), text("<environment_details>\n# Current Working Directory (/work/app) Files\nsrc/\n</environment_details>")] },
  { role: "assistant", content: [text("<thinking>look first</thinking>\n<read_file>\n<path>app.css</path>\n</read_file>")] },
  { role: "user", content: [text("[read_file for 'app.css'] Result: …")] },
  { role: "assistant", content: [text("<write_to_file>\n<path>app.css</path>\n<content>\n<thinking>not a tool</thinking>\n</content>\n</write_to_file>")] },
]);
put(`${sessions}/${legacy}/${legacy}.json`, manifest(legacy, { legacyTask: true, ...usageMeta(99999, 999, 0, 0) }, { cwd: "/work/app" }));
put(`${sessions}/${legacy}/${legacy}.messages.json`, { version: 1, agent: "lead", sessionId: legacy, messages: [
  { role: "user", content: [text("<task>\nadd a dark mode toggle\n</task>")] },
  { role: "assistant", content: toolUse("read_file"), modelInfo: { id: sonnet.modelId, provider: "unknown" }, metrics: metrics(16252, 420, 8000, 8200) },
  { role: "user", content: "Warning: this is a legacy conversation, which means tool names may have changed. Please use the most up-to-date tools you are aware of." },
  user("u-resume", 1796300000000, '<user_input mode="act">also add a keyboard shortcut</user_input>'),
  asst("a-resume", 1796300001000, metrics(9000, 80, 8800, 150), "editor"),
] });

// --- Cline CLI 1.x/2.x task (~/.cline/data/tasks): model from task_metadata.json, cwd from taskHistory.json --------
const cli = "1765000000000", C = 1765000000000;
put(`.cline/data/tasks/${cli}/ui_messages.json`, [
  { ts: C, type: "say", say: "text", text: "fix the flaky test" },
  req(C + 5, "api_req_started", { tokensIn: 100, tokensOut: 20, cacheWrites: 0, cacheReads: 0 }),
]);
put(`.cline/data/tasks/${cli}/task_metadata.json`, { files_in_context: [], model_usage: [{ ts: C - 1, model_id: "deepseek-chat", model_provider_id: "deepseek", mode: "act" }] });
put(`.cline/data/tasks/${cli}/api_conversation_history.json`, [
  { role: "user", content: [text("<task>\nfix the flaky test\n</task>")] },
  { role: "assistant", content: toolUse("execute_command") },
]);
put(".cline/data/state/taskHistory.json", [{ id: cli, ts: C, task: "fix the flaky test", tokensIn: 100, tokensOut: 20, totalCost: 0, cwdOnTaskInitialization: "/work/cli" }]);

// --- SDK session imported from Claude Code, then continued in Cline; and one whose transcript lost turns -------------
const imported = "1796400000000_imprt", I = 1796400000000;
put(`${sessions}/${imported}/${imported}.json`, manifest(imported, { sessionHistoryOrigin: { mode: "import", trigger: "claude-code" },
  importedFrom: { tool: "claude-code", sourceSessionId: "abc", importedAt: new Date(I).toISOString() }, ...usageMeta(9000, 90, 0, 0) }));
put(`${sessions}/${imported}/${imported}.messages.json`, { version: 1, agent: "lead", sessionId: imported, messages: [
  user("iu", I - 5000, "<user_input mode=\"act\">a prompt typed in Claude Code</user_input>"),
  asst("ia", I - 4000, metrics(5000, 50, 0, 0), "Bash"),
  user("cu", I + 1000, '<user_command slash="review">the diff</user_command>'),
  asst("ca", I + 2000, metrics(700, 30, 600, 0), "read_files"),
] });
const lossy = "1796500000000_lossy";
put(`${sessions}/${lossy}/${lossy}.json`, manifest(lossy, { ...usageMeta(5000, 60, 2000, 0) }, { ended_at: new Date(1796500009000).toISOString() }));
put(`${sessions}/${lossy}/${lossy}.messages.json`, { version: 1, agent: "lead", sessionId: lossy, messages: [asst("la", 1796500001000, metrics(1000, 10, 0, 0))] });

// --- Roo CLI (~/.vscode-mock/global-storage/tasks): a resumed task, and a parent with a new_task subtask -------------
const roo = ".vscode-mock/global-storage/tasks", R = "01a236c5-797b-7674-be55-d43e05215717";
const P = "01a236c8-a1a2-72de-a9b9-f4f1c454401a", K = "01a236c8-a831-77a0-9d97-74ff79932f24";
const rreq = (ts, tokensIn, tokensOut, cacheWrites, cacheReads, apiProtocol = "anthropic") =>
  req(ts, "api_req_started", { apiProtocol, tokensIn, tokensOut, cacheWrites, cacheReads, cost: 0.001 });
const env = (ts, model, cwd) => ({ role: "user", ts, content: [text("<user_message>\n…\n</user_message>"),
  text(`<environment_details>\n# Current Mode\n<slug>code</slug>\n<model>${model}</model>\n${cwd ? `\n# Current Workspace Directory (${cwd}) Files\n` : ""}</environment_details>`)] });
const call = (ts, ...names) => ({ role: "assistant", ts, content: [text("…"), ...toolUse(...names)] });
const haiku = "claude-haiku-4-5-20251001";
put(`${roo}/${R}/ui_messages.json`, [
  { ts: 1796215241087, type: "say", say: "text", text: "create notes.txt containing hi, then read it back and tell me its contents" },
  rreq(1796215241104, 9502, 102, 9499, 0),
  { ts: 1796215242335, type: "ask", ask: "tool", text: J({ tool: "newFileCreated", path: "notes.txt" }) },
  rreq(1796215243816, 9818, 70, 316, 9499),
  rreq(1796215245312, 10072, 130, 254, 9815),
  { ts: 1796215460110, type: "ask", ask: "resume_task", text: "" },
  { ts: 1796215471096, type: "say", say: "user_feedback", text: "now append a second line bye to notes.txt" },
  rreq(1796215471112, 10419, 116, 347, 10069),
  rreq(1796215473792, 10793, 41, 374, 10416),
  rreq(1796215474695, 11172, 111, 379, 10790),
]);
put(`${roo}/${R}/api_conversation_history.json`, [env(1796215241133, haiku, "/lab/work/roo"), call(1796215242347, "write_to_file"),
  env(1796215243850, haiku), call(1796215245104, "read_file"), env(1796215245323, haiku), call(1796215247023, "attempt_completion"),
  env(1796215471131, haiku), call(1796215472864, "apply_diff"), env(1796215474704, haiku), call(1796215475877, "attempt_completion")]);
put(`${roo}/${R}/history_item.json`, { id: R, number: 1, ts: 1796215476067, task: "create notes.txt…", tokensIn: 61776, tokensOut: 570,
  cacheWrites: 11169, cacheReads: 50589, totalCost: 0.02, workspace: "/lab/work/roo", mode: "code" });
put(`${roo}/${P}/ui_messages.json`, [
  { ts: 1796215447974, type: "say", say: "text", text: "Use the new_task tool to start one subtask in code mode" },
  rreq(1796215447984, 9531, 122, 546, 8982),
  { ts: 1796215448769, type: "ask", ask: "tool", text: J({ tool: "newTask", mode: "code", content: "List the files in the current directory and report them via attempt_completion." }) },
  { ts: 1796215452056, type: "say", say: "subtask_result", text: "notes.txt" },
  rreq(1796215452092, 9899, 26, 368, 9528),
  rreq(1796215452915, 10255, 97, 356, 9896),
]);
put(`${roo}/${P}/api_conversation_history.json`, [env(1796215448002, haiku, "/lab/work/roo"), call(1796215449698, "new_task")]);
put(`${roo}/${K}/ui_messages.json`, [
  { ts: 1796215449650, type: "say", say: "text", text: "List the files in the current directory and report them via attempt_completion." },
  rreq(1796215449658, 9500, 85, 515, 8982),
  rreq(1796215450729, 9752, 103, 252, 9497),
]);
put(`${roo}/${K}/api_conversation_history.json`, [env(1796215449672, haiku, "/lab/work/roo"), call(1796215450727, "list_files")]);
put(`${roo}/${K}/history_item.json`, { id: K, parentTaskId: P, number: 1, ts: 1796215452040, task: "List the files…", workspace: "/lab/work/roo" });

// --- Roo extension in VSCodium on Linux, 2025: old token semantics; a subtask known only by its brief ---------------
const vsc = ".config/VSCodium/User/globalStorage/rooveterinaryinc.roo-cline/tasks", O = Date.UTC(2025, 5, 1);
put(`${vsc}/old-parent/ui_messages.json`, [
  { ts: O, type: "say", say: "text", text: "refactor the parser" },
  rreq(O + 10, 50, 400, 6000, 0),                // anthropic before 2025-10-31: tokensIn excludes cache
  { ts: O + 20, type: "ask", ask: "tool", text: J({ tool: "newTask", mode: "code", content: "Write tests for parser.ts" }) },
  rreq(O + 90, 7000, 30, 0, 6500, "openai"),     // openai protocol: tokensIn includes cache
]);
put(`${vsc}/old-parent/api_conversation_history.json`, [env(O + 5, "claude-sonnet-4-20250514", "/work/parser"), call(O + 15, "new_task"),
  env(O + 85, "openai/gpt-4.1"), call(O + 95, "attempt_completion")]);
put(`${vsc}/old-child/api_conversation_history.json`, [env(O + 35, "claude-sonnet-4-20250514")]);
put(`${vsc}/old-child/ui_messages.json`, [
  { ts: O + 30, type: "say", say: "text", text: "Write tests for parser.ts" },
  rreq(O + 40, 20, 90, 3000, 0),
  { ts: O + 50, type: "say", say: "user_feedback", text: "use vitest" },
]);
// --- Roo customStoragePath set in VS Code's settings.json (JSONC) ---------------------------------------------------
const store = path.join(home, "roo store");
put(".config/Code/User/settings.json", `{\n  // custom location\n  "editor.fontSize": 13,\n  "roo-cline.customStoragePath": ${J(store)},\n}\n`);
put(path.relative(home, path.join(store, "tasks", "custom-task", "ui_messages.json")), [
  { ts: O, type: "say", say: "text", text: "explain this repo" },
  rreq(O + 1, 900, 10, 0, 0),
]);

// --- Kilo: CLI 0.x task folder and a kilo.db (rows from a real Kilo CLI 7.8.40 run, plus a migrated copy) ------------
put(".kilocode/cli/global/tasks/kilo-old/ui_messages.json", [
  { ts: O, type: "say", say: "text", text: "port the legacy prompt" },
  rreq(O + 5, 1200, 50, 0, 1000, "openai"),
]);
put(".kilocode/cli/global/tasks/kilo-old/api_conversation_history.json", [env(O + 2, "anthropic/claude-sonnet-4.5", "/work/kilo-old"), call(O + 6, "read_file")]);
fs.mkdirSync(path.join(home, ".local/share/kilo"), { recursive: true });
const db = new DatabaseSync(path.join(home, ".local/share/kilo/kilo.db"));
db.exec(`
  create table session (id text primary key, parent_id text, directory text not null);
  create table message (id text primary key, session_id text, time_created integer, time_updated integer, data text);
  create table part (id text primary key, message_id text, session_id text, time_created integer, time_updated integer, data text);
`);
const ins = (sql, ...rows) => { const s = db.prepare(sql); for (const r of rows) s.run(...r); };
const S = "ses_dc93ce0ceffe22Xh3NSKY1U8mE", M = "ses_migrated_0123456789abcdef0123456789";
const tok = (input, output, reasoning, read, write) => ({ input, output, reasoning, cache: { read, write } });
const km = (mid, sid, ts, data) => [mid, sid, ts, ts, J({ time: { created: ts }, ...data })];
const kp = (pid, mid, sid, ts, data) => [pid, mid, sid, ts, ts, J(data)];
ins("insert into session values (?, ?, ?)", [S, null, "/lab/work/kilo"], [M, null, "/work/kilo-old"]);
ins("insert into message values (?, ?, ?, ?, ?)",
  km("msg_236c32575001kQADE7ULphqLHK", S, 1796215088501, { role: "user" }),
  km("msg_236c32821001UYxFJmzKsW0w16", S, 1796215089185, { role: "assistant", modelID: "claude-haiku-5-5", path: { cwd: "/lab/work/kilo" }, tokens: tok(4, 83, 0, 0, 22299) }),
  km("msg_236c364e7001uf43p8lCNBQrkd", S, 1796215104743, { role: "assistant", modelID: "claude-haiku-5-5", path: { cwd: "/lab/work/kilo" }, tokens: tok(4, 87, 140, 22519, 112) }),
  km("msg_migrated_aaaaaaaaaaaaaaaaaaaaaaaaaa", M, O, { role: "user", agent: "user", model: { providerID: "legacy", modelID: "legacy" } }),
  km("msg_migrated_bbbbbbbbbbbbbbbbbbbbbbbbbb", M, O + 6, { role: "assistant", modelID: "legacy", providerID: "legacy", tokens: tok(0, 0, 0, 0, 0) }));
ins("insert into part values (?, ?, ?, ?, ?, ?)",
  kp("prt_1", "msg_236c32575001kQADE7ULphqLHK", S, 1796215088501, { type: "text", text: "create notes.txt containing hi, then read it back and tell me its contents" }),
  kp("prt_2", "msg_236c32821001UYxFJmzKsW0w16", S, 1796215089185, { type: "tool", tool: "write", callID: "toolu_017wzc2mpxfd77iGV8a1uxVw" }),
  kp("prt_3", "msg_236c364e7001uf43p8lCNBQrkd", S, 1796215104743, { type: "tool", tool: "write", callID: "toolu_01NaoYLYkYy6G4qFNLpSTpCn" }),
  kp("prt_migrated_1", "msg_migrated_aaaaaaaaaaaaaaaaaaaaaaaaaa", M, O, { type: "text", text: "port the legacy prompt" }),
  kp("prt_migrated_2", "msg_migrated_bbbbbbbbbbbbbbbbbbbbbbbbbb", M, O + 6, { type: "tool", tool: "read", callID: "migrated-call" }));
db.close();

process.env.HOME = home; // util.js reads HOME at import time
for (const k of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "APPDATA", "CLINE_DIR", "CLINE_DATA_DIR", "CLINE_SESSION_DATA_DIR", "KILO_DB"]) delete process.env[k];
const cline = await import("../src/collectors/cline.js");

async function run(collector) {
  const usage = [], prompts = [], tools = [];
  const r = await collector.collect({ usage: (e) => usage.push(e), prompt: (e) => prompts.push(e), tool: (e) => tools.push(e) });
  return { r, usage, prompts, tools };
}
const split = (u) => [u.input, u.cacheRead, u.cacheWrite, u.output];
const total = (list) => list.reduce((a, u) => a.map((v, i) => v + split(u)[i]), [0, 0, 0, 0]);
const count = (list) => { const o = {}; for (const t of list) o[t.name] = (o[t.name] || 0) + 1; return o; };

test("cline: SDK sessions, subagents, pre-SDK tasks, migration, import and lost turns", async () => {
  const { r, usage, prompts, tools } = await run(cline);
  assert.equal(r.files, 2 + 6); // two task folders, six messages files
  const of = (sid) => usage.filter((u) => u.session === sid);
  // inputTokens includes cache: 4375 + 4683 + 11204 + 11555 = 31817 = the manifest's own total
  assert.deepEqual(total(of(sdk)), [31817 - 15571 - 15571, 15571, 15571, 554]);
  assert.deepEqual(total(of(spawn)), [28163 - 13819 - 13819, 13819, 13819, 385]);
  assert.ok(of(spawn).every((u) => u.cwd === "/lab/work/cline" && u.model === "claude-haiku-5-5"));
  // legacy folder counted once (cache split as written); the stamped copy is skipped, the resumed turn is counted
  assert.deepEqual(of(legacy).map((u) => [u.model, ...split(u)]), [
    ["claude-sonnet-4-5-20250929", 12, 0, 8000, 300], ["gpt-5.1", 40, 8000, 200, 120], ["gpt-5.1", 5, 1000, 0, 50],
    ["claude-haiku-5-5", 50, 8800, 150, 80]]);
  assert.ok(of(legacy).every((u) => u.cwd === "/work/app"));
  assert.deepEqual(of(cli).map((u) => [u.model, u.cwd, ...split(u)]), [["deepseek-chat", "/work/cli", 100, 0, 0, 20]]);
  assert.deepEqual(of(imported).map(split), [[100, 600, 0, 30]]);
  assert.deepEqual(of(lossy).map(split), [[1000, 0, 0, 10], [2000, 2000, 0, 50]]);
  assert.deepEqual(prompts.map((p) => p.text).sort(), ["/review the diff", "add a dark mode toggle", "also add a keyboard shortcut",
    "create notes.txt containing hi, then read it back and tell me its contents", "fix the flaky test", "make it blue",
    "now append a second line bye to notes.txt", "Use the spawn_agent tool to start one subagent"].sort());
  assert.deepEqual(count(tools), { editor: 3, read_files: 3, submit_and_exit: 1, spawn_agent: 1, run_commands: 1,
    read_file: 1, write_to_file: 1, execute_command: 1 });
});

test("roo: total-input tokensIn, old exclusive tokensIn, subtasks by history item or brief, custom storage", async () => {
  const { r, usage, prompts, tools } = await run(cline.roo);
  assert.equal(cline.roo.id, "roo-code");
  assert.equal(r.files, 6);
  const of = (sid) => usage.filter((u) => u.session === sid);
  // history_item.json totals: tokensIn 61776 (incl. cache), cacheReads 50589, cacheWrites 11169, tokensOut 570
  assert.deepEqual(total(of(R)), [61776 - 50589 - 11169, 50589, 11169, 570]);
  assert.ok(usage.every((u) => u.source === "roo-code"));
  assert.ok(of(R).every((u) => u.model === haiku && u.cwd === "/lab/work/roo"));
  assert.equal(of(K).length, 0);
  // every Roo CLI request above was 3 uncached tokens; the subtask's requests land on the parent's session
  assert.deepEqual(total(of(P)), [5 * 3, 8982 + 9528 + 9896 + 8982 + 9497, 546 + 368 + 356 + 515 + 252, 122 + 26 + 97 + 85 + 103]);
  assert.deepEqual(of("old-parent").map((u) => [u.model, u.cwd, ...split(u)]).sort(), [
    ["claude-sonnet-4-20250514", "/work/parser", 50, 0, 6000, 400], ["claude-sonnet-4-20250514", "/work/parser", 20, 0, 3000, 90],
    ["openai/gpt-4.1", "/work/parser", 500, 6500, 0, 30]].sort());
  assert.deepEqual(of("custom-task").map(split), [[900, 0, 0, 10]]);
  assert.deepEqual(prompts.map((p) => [p.session, p.text]).sort(), [
    [R, "create notes.txt containing hi, then read it back and tell me its contents"], [R, "now append a second line bye to notes.txt"],
    [P, "Use the new_task tool to start one subtask in code mode"], ["custom-task", "explain this repo"],
    ["old-parent", "refactor the parser"], ["old-parent", "use vitest"]].sort());
  assert.deepEqual(count(tools), { write_to_file: 1, read_file: 1, attempt_completion: 3, apply_diff: 1, new_task: 2, list_files: 1 });
});

test("kilo: legacy task folders plus kilo.db, migrated copies skipped", async () => {
  const { r, usage, prompts, tools } = await run(cline.kilo);
  assert.equal(cline.kilo.id, "kilo-code");
  assert.equal(r.files, 1 + 5); // one task folder, five kilo.db messages
  assert.ok(usage.every((u) => u.source === "kilo-code"));
  assert.deepEqual(usage.map((u) => [u.session, u.model, ...split(u)]).sort(), [
    ["kilo-old", "anthropic/claude-sonnet-4.5", 200, 1000, 0, 50],
    [S, "claude-haiku-5-5", 4, 0, 22299, 83], [S, "claude-haiku-5-5", 4, 22519, 112, 227]].sort());
  assert.deepEqual(prompts.map((p) => p.text).sort(), ["create notes.txt containing hi, then read it back and tell me its contents", "port the legacy prompt"]);
  assert.deepEqual(count(tools), { read_file: 1, write: 2 });
});
