// Forge (antinomyhq/forge, "forgecode" on npm): one SQLite file, <base>/.forge.db, where <base> is $FORGE_CONFIG,
// else ~/forge (legacy, used while it exists), else ~/.forge. Table `conversations`: one row per conversation with the
// whole transcript as JSON in `context` ({conversation_id, initiator?, messages: [{message: {text|tool|image}, usage?}]}).
// - Assistant entries carry `usage` {prompt_tokens, completion_tokens, cached_tokens} as {actual|approx: n}.
//   prompt_tokens includes cache reads and writes (Anthropic: input + cache_creation + cache_read); cached_tokens is
//   cache reads only, so cache writes stay inside `input`. Reasoning is inside completion_tokens.
// - Compaction replaces a range of messages with one summary user message that carries the summed usage of the
//   range, so summing every entry's usage still gives the whole conversation.
// - Messages have no timestamps. Each user turn embeds the local date (<system_date>YYYY-MM-DD</system_date>); a turn
//   on the row's created_at / updated_at day takes that time, any other day local noon.
// - Subagents (the Task tool) run as separate conversations with initiator "agent"; the parent's tool result names
//   the child's conversation_id, which links it to the root. Their first user message is the parent's brief.
// - `forge conversation clone` copies a row under a new id with the same created_at; the messages a conversation
//   shares with an earlier-read one of the same created_at are skipped.
import path from "node:path";
import { HOME, exists, tryJSON, num, withSqlite, dayKey } from "../util.js";

export const id = "forge";
export const label = "Forge";

function databases() {
  if (process.env.FORGE_CONFIG) return [path.join(process.env.FORGE_CONFIG, ".forge.db")];
  return [path.join(HOME, "forge", ".forge.db"), path.join(HOME, ".forge", ".forge.db")];
}

const tokens = (c) => num(c?.actual ?? c?.approx);
/** Diesel NaiveDateTime "2026-12-02 12:34:58.343896835", stored in UTC. */
const utc = (s) => (typeof s === "string" ? Date.parse(s.replace(" ", "T").replace(/(\.\d{3})\d+/, "$1") + "Z") || 0 : 0);

export async function collect(sink) {
  const convs = new Map();   // conversation_id -> { ctx, created, start, end }
  for (const file of databases()) {
    if (!exists(file)) continue;
    const rows = await withSqlite(file, (db) =>
      db.prepare("select conversation_id, context, created_at, updated_at from conversations where context is not null order by updated_at").all());
    if (!rows) continue;
    for (const r of rows) {
      if (convs.has(r.conversation_id)) continue;
      const ctx = tryJSON(r.context);
      if (!Array.isArray(ctx?.messages)) continue;
      const start = utc(r.created_at);
      convs.set(r.conversation_id, { ctx, created: r.created_at, start, end: utc(r.updated_at) || start });
    }
  }

  // Task tool results name the conversation the subagent ran in (clones repeat them; the first claim wins).
  const parentOf = new Map();
  for (const [cid, { ctx }] of convs) {
    for (const e of ctx.messages) {
      for (const v of e.message?.tool?.output?.values || []) {
        const child = v && typeof v === "object" && Object.values(v)[0]?.conversation_id;
        if (child && child !== cid && !parentOf.has(child)) parentOf.set(child, cid);
      }
    }
  }
  const rootOf = (cid) => {
    for (let seen = new Set([cid]); parentOf.has(cid) && !seen.has(parentOf.get(cid)); ) seen.add(cid = parentOf.get(cid));
    return cid;
  };

  const byCreated = new Map(); // created_at -> message lists already read
  for (const [cid, { ctx, created, start, end }] of convs) {
    const session = rootOf(cid);
    const child = session !== cid || ctx.initiator === "agent";
    const twins = byCreated.get(created) || [];
    byCreated.set(created, [...twins, ctx.messages]);
    let shared = 0;
    for (const other of twins) {
      let n = 0;
      while (n < Math.min(other.length, ctx.messages.length) && JSON.stringify(other[n]) === JSON.stringify(ctx.messages[n])) n++;
      shared = Math.max(shared, n);
    }
    const cwdTag = ctx.messages.map((e) => e.message?.text).find((t) => t?.role === "System" && t.content?.includes("<current_working_directory>"));
    const cwd = cwdTag?.content.match(/<current_working_directory>([^<]*)</)?.[1] || null;
    const dayTs = (day) => (day === dayKey(start) ? start : day === dayKey(end) ? end : Date.parse(`${day}T12:00:00`) || start);
    let ts = start, model = null;
    for (const [i, e] of ctx.messages.entries()) {
      const t = e.message?.text;
      model = t?.model || model; // compaction summaries carry usage but no model
      const day = t?.role === "User" && t.content?.match(/<system_date>(\d{4}-\d{2}-\d{2})<\/system_date>/)?.[1];
      if (day) ts = dayTs(day);
      if (i < shared) continue;
      if (t?.role === "User") {
        const text = t.raw_content?.Text;
        if (!child && typeof text === "string" && text.trim()) sink.prompt({ source: id, ts, session, cwd, text: text.trim() });
      }
      if (t?.role === "Assistant") for (const c of t.tool_calls || []) if (c?.name) sink.tool({ source: id, ts, name: c.name });
      const u = e.usage;
      if (!u) continue;
      const prompt = tokens(u.prompt_tokens), cached = tokens(u.cached_tokens), output = tokens(u.completion_tokens);
      if (!prompt && !output) continue;
      sink.usage({
        source: id, ts, model, session, cwd,
        input: Math.max(0, prompt - cached), cacheRead: cached, cacheWrite: 0, output,
      });
    }
  }
  return { files: convs.size };
}
