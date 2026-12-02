// OpenCode (sst/opencode): $XDG_DATA_HOME/opencode (default ~/.local/share/opencode). Three layouts, merged:
//  1. opencode*.db, v1 tables `session` / `message` / `part` (opencode 1.x): JSON in `data`, same shapes as (3).
//  2. opencode*.db, v2 tables `session_v2` / `session_message` / `session_part` (opencode 2.x): message `type`
//     column (user | synthetic | assistant | ...); assistant data carries model {id, providerID} and tokens; tool calls
//     live in session_part (type "tool", data.name) or, in older rows, inside data.content.
//  3. storage/ JSON (pre-DB versions): session/<project>/<id>.json, message/<sessionID>/<id>.json, part/<msgID>/<id>.json.
// Read in that order; a message id already seen is skipped, so the DB wins over storage/. Forks copy the parent's
// messages under new ids with the same timestamps and tokens, so usage, prompts and tool calls are also deduped by content.
// tokens.input excludes cache; reasoning is folded into output. Child (subagent) sessions count toward their root session
// and never yield prompts (their first user message is the parent agent's task brief).
// Forks of OpenCode reuse the reader through opencodeCollector(source, locate) (Kilo Code: see cline.js).
// Kilo imports its legacy extension's and Roo Code's task folders as msg_migrated_* messages with zero tokens; those copies
// are skipped, since the task folders themselves are read by cline.js.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HOME, walk, tryJSON, num } from "../util.js";

export const id = "opencode";
export const label = "OpenCode";

/** `locate()` -> { dbs: SQLite paths, storage: storage/ dir or null }. */
export function opencodeCollector(source, locate) {
  return async function collect(sink) {
    const { dbs, storage } = locate();
    const emit = emitter(sink, source);
    for (const db of dbs) await readDb(db, emit);
    if (storage) readStorage(storage, emit);
    return { files: emit.rows, sessions: emit.sessions.size };
  };
}

/** <dataHome>/<app>, its SQLite files whose names match `dbName`, and its storage/ dir. */
export function xdgLayout(app, dbName) {
  const base = path.join(process.env.XDG_DATA_HOME || path.join(HOME, ".local", "share"), app);
  let names = [];
  try { names = fs.readdirSync(base).filter((n) => dbName.test(n)).sort(); } catch {}
  return { base, dbs: names.map((n) => path.join(base, n)), storage: path.join(base, "storage") };
}

export const collect = opencodeCollector(id, () => xdgLayout("opencode", /^opencode.*\.db$/));

/** Normalized message -> sink calls, with id and content dedupe. */
function emitter(sink, source) {
  const seenMsg = new Set(), seenUsage = new Set(), seenPrompt = new Set(), seenTool = new Set();
  const emit = (m) => {
    emit.rows++;
    if (seenMsg.has(m.id) || m.id?.startsWith("msg_migrated_")) return;
    seenMsg.add(m.id);
    const ts = num(m.ts);
    if (!ts) return;
    emit.sessions.add(m.session);
    if (m.tokens) {
      const t = m.tokens;
      const input = num(t.input), cacheRead = num(t.cacheRead), cacheWrite = num(t.cacheWrite), output = num(t.output) + num(t.reasoning);
      const key = `${ts}|${m.model}|${input}|${cacheRead}|${cacheWrite}|${output}`;
      if (input + cacheRead + cacheWrite + output > 0 && !seenUsage.has(key)) {
        seenUsage.add(key);
        sink.usage({ source, ts, model: m.model, session: m.session, cwd: m.cwd, input, cacheRead, cacheWrite, output });
      }
    }
    if (m.text && !m.child) {
      const text = m.text.trim(), key = `${ts}|${text}`;
      if (text && !text.startsWith("<") && !seenPrompt.has(key)) {
        seenPrompt.add(key);
        sink.prompt({ source, ts, session: m.session, cwd: m.cwd, text });
      }
    }
    for (const t of m.tools || []) {
      if (!t.name) continue;
      if (t.call) { if (seenTool.has(t.call)) continue; seenTool.add(t.call); }
      sink.tool({ source, ts: num(t.ts) || ts, name: t.name });
    }
  };
  emit.rows = 0;
  emit.sessions = new Set();
  return emit;
}

/** id -> {parent, directory}; returns (sessionId) -> {session: root id, child, cwd}. */
function resolver(sessions) {
  return (sid) => {
    const own = sessions.get(sid);
    let root = sid, cur = own;
    for (let hops = 0; cur?.parent && hops < 50; hops++) { root = cur.parent; cur = sessions.get(root); }
    return { session: root, child: root !== sid, cwd: own?.directory || cur?.directory || null };
  };
}

/** Sum of step-finish parts when present (v1 message tokens can hold only the last step), else the message's own. */
function tokensOf(msgTokens, steps) {
  const src = steps?.length ? steps : msgTokens ? [msgTokens] : [];
  if (!src.length) return null;
  const t = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 };
  for (const s of src) {
    t.input += num(s.input); t.output += num(s.output); t.reasoning += num(s.reasoning);
    t.cacheRead += num(s.cache?.read); t.cacheWrite += num(s.cache?.write);
  }
  return t;
}

const humanText = (parts) => parts.filter((p) => p.type === "text" && !p.synthetic && !p.ignored && typeof p.text === "string")
  .map((p) => p.text).join("\n");

async function readDb(src, emit) {
  let DatabaseSync;
  try { ({ DatabaseSync } = await import("node:sqlite")); } catch { return; }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tokenwrapped-oc-"));
  try {
    const copy = path.join(tmp, "o.db");
    fs.copyFileSync(src, copy);
    for (const e of ["-wal", "-shm"]) if (fs.existsSync(src + e)) fs.copyFileSync(src + e, copy + e);
    const db = new DatabaseSync(copy, { readOnly: true });
    try {
      const tables = new Set(db.prepare("select name from sqlite_master where type = 'table'").all().map((r) => r.name));
      const cols = (t) => new Set(db.prepare(`pragma table_info(${t})`).all().map((c) => c.name));
      const sessions = new Map();
      for (const t of ["session", "session_v2"]) {
        if (!tables.has(t)) continue;
        const c = cols(t);
        if (!c.has("id")) continue;
        const pick = (n) => (c.has(n) ? n : "NULL");
        for (const r of db.prepare(`select id, ${pick("parent_id")} parent, ${pick("directory")} directory from ${t}`).iterate())
          sessions.set(r.id, { parent: r.parent, directory: r.directory });
      }
      const resolve = resolver(sessions);
      // MiMo Code copies Claude Code / Codex / OpenCode sessions into its DB and records the copied message ids in
      // these tables; their own collectors count them.
      const imported = new Set();
      for (const t of ["claude_import", "external_import"]) {
        if (!tables.has(t) || !cols(t).has("message_ids")) continue;
        for (const r of db.prepare(`select message_ids ids from ${t}`).iterate()) for (const i of tryJSON(r.ids) || []) imported.add(i);
      }
      if (tables.has("message") && tables.has("part")) readV1(db, resolve, emit, imported);
      if (tables.has("session_message")) readV2(db, tables.has("session_part"), resolve, emit);
    } finally { db.close(); }
  } catch {} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

function readV1(db, resolve, emit, imported) {
  const parts = new Map(); // message id -> {steps, tools, texts}
  const get = (mid) => { let p = parts.get(mid); if (!p) parts.set(mid, (p = { steps: [], tools: [], texts: [] })); return p; };
  const q = db.prepare(`select p.message_id mid, p.time_created created, json_extract(p.data, '$.type') type,
      json_extract(p.data, '$.tokens') tokens, json_extract(p.data, '$.tool') tool, json_extract(p.data, '$.callID') call,
      json_extract(p.data, '$.state.time.start') start,
      case when json_extract(p.data, '$.type') = 'text' then json_extract(p.data, '$.text') end text,
      json_extract(p.data, '$.synthetic') synthetic, json_extract(p.data, '$.ignored') ignored
    from part p join message m on m.id = p.message_id
    where json_extract(p.data, '$.type') in ('step-finish', 'tool')
       or (json_extract(p.data, '$.type') = 'text' and json_extract(m.data, '$.role') = 'user')
    order by p.message_id, p.id`);
  for (const r of q.iterate()) {
    const p = get(r.mid);
    if (r.type === "step-finish") { const t = tryJSON(r.tokens); if (t) p.steps.push(t); }
    else if (r.type === "tool") p.tools.push({ name: r.tool, call: r.call, ts: r.start || r.created });
    else p.texts.push({ type: "text", text: r.text, synthetic: !!r.synthetic, ignored: !!r.ignored });
  }
  for (const r of db.prepare("select id, session_id, time_created, data from message").iterate()) {
    const d = tryJSON(r.data);
    if (!d || imported.has(r.id)) { emit.rows++; continue; }
    const p = parts.get(r.id), s = resolve(r.session_id);
    // MiMo Code runs task-tool subagents inside the parent session; their user messages (the brief) carry task_id.
    emit({
      id: r.id, ts: d.time?.created || r.time_created, session: s.session, child: s.child || !!d.task_id, cwd: d.path?.cwd || s.cwd,
      model: d.modelID, tokens: d.role === "assistant" ? tokensOf(d.tokens, p?.steps) : null,
      text: d.role === "user" && p ? humanText(p.texts) : null, tools: p?.tools,
    });
  }
}

function readV2(db, hasParts, resolve, emit) {
  const tools = new Map(); // message id -> [{name, call, ts}]
  const add = (mid, t) => { const l = tools.get(mid); if (l) l.push(t); else tools.set(mid, [t]); };
  if (hasParts) {
    for (const r of db.prepare(`select message_id mid, call_id call, time_created created, json_extract(data, '$.name') name,
        json_extract(data, '$.time.created') start from session_part where type = 'tool'`).iterate())
      add(r.mid, { name: r.name, call: r.call, ts: r.start || r.created });
  }
  for (const r of db.prepare(`select m.id mid, m.time_created created, json_extract(c.value, '$.name') name,
      json_extract(c.value, '$.id') call, json_extract(c.value, '$.time.created') start
    from session_message m, json_each(m.data, '$.content') c
    where m.type = 'assistant' and json_extract(c.value, '$.type') = 'tool'`).iterate())
    add(r.mid, { name: r.name, call: r.call, ts: r.start || r.created });
  const q = db.prepare(`select id, session_id, type, time_created, json_extract(data, '$.time.created') ts,
      json_extract(data, '$.model.id') model, json_extract(data, '$.tokens') tokens,
      case when type = 'user' then json_extract(data, '$.text') end text
    from session_message where type in ('user', 'assistant')`);
  for (const r of q.iterate()) {
    const s = resolve(r.session_id);
    emit({
      id: r.id, ts: r.ts || r.time_created, session: s.session, child: s.child, cwd: s.cwd, model: r.model,
      tokens: r.type === "assistant" ? tokensOf(tryJSON(r.tokens), null) : null,
      text: r.type === "user" && typeof r.text === "string" ? r.text : null, tools: tools.get(r.id),
    });
  }
}

function readJSON(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

function readStorage(dir, emit) {
  const sessions = new Map();
  for (const f of walk(path.join(dir, "session"), (n) => n.endsWith(".json"))) {
    const s = readJSON(f);
    if (s?.id) sessions.set(s.id, { parent: s.parentID, directory: s.directory });
  }
  const resolve = resolver(sessions);
  for (const f of walk(path.join(dir, "message"), (n) => n.endsWith(".json"))) {
    const d = readJSON(f);
    if (!d?.id) { emit.rows++; continue; }
    const parts = walk(path.join(dir, "part", d.id), (n) => n.endsWith(".json")).sort().map(readJSON).filter(Boolean);
    const s = resolve(d.sessionID || path.basename(path.dirname(f)));
    emit({
      id: d.id, ts: d.time?.created, session: s.session, child: s.child, cwd: d.path?.cwd || s.cwd, model: d.modelID,
      tokens: d.role === "assistant" ? tokensOf(d.tokens, parts.filter((p) => p.type === "step-finish").map((p) => p.tokens).filter(Boolean)) : null,
      text: d.role === "user" ? humanText(parts) : null,
      tools: parts.filter((p) => p.type === "tool").map((p) => ({ name: p.tool, call: p.callID, ts: p.state?.time?.start })),
    });
  }
}
