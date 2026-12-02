// Muse Code (Meta, `muse` CLI / TUI / `muse serve`).
// Format verified against Muse Code 1.4.25 (binary strings, its bundled session-reader script, @muse-code/sdk 1.4.25
// types) and logs written by its offline echo provider; no live model run (Muse needs a Meta account or META_API_KEY).
//   ${XDG_DATA_HOME:-~/.local/share}/muse/sessions/YYYY/MM/DD/<session-id>/session.jsonl   (same layout on every OS)
//   <session-id>/subagent/<child-id>/session.jsonl (nests deeper for a child's children; reminder/observer agents too)
// One record per line: {id, stream, sequence, recorded_at (µs), record_type, payload_type, payload}; a line may instead be
// a retained frame {retained_frame, children: [{record_json: "<record>"}]} holding records written in one transaction.
//   runtime.session.metadata                 payload.record {provider_id, workspace_root}
//   runtime.session, payload.kind "run", payload.event:
//     started                                prompt: what the person typed for that run (Muse's own reader treats it so)
//     model_completed                        usage {input_tokens, cached_tokens, output_tokens, reasoning_tokens,
//                                            cache_read_tokens?, cache_write_tokens?, prompt_tokens?}, model?
//     assistant_tool_calls_committed         tool_calls [{name, args, call_id}]
// Usage is the provider's raw counters. The Meta API reports OpenAI Responses usage: cached_tokens are inside
// input_tokens and reasoning inside output_tokens. Providers that report cache reads/writes beside the input
// (Anthropic) set cache_read_tokens/cache_write_tokens; prompt_tokens, when present, is Muse's counted-once prompt total.
// Muse's /import and resume-claude/resume-codex skills only read other agents' transcripts and never copy their
// events into Muse logs, so nothing here double counts claude.js or codex.js.
import path from "node:path";
import { HOME, walk, lines, tryJSON, num } from "../util.js";

export const id = "muse";
export const label = "Muse Code";

function root() {
  const xdg = process.env.XDG_DATA_HOME?.trim();
  return path.join(xdg && path.isAbsolute(xdg) ? xdg : path.join(HOME, ".local", "share"), "muse", "sessions");
}

/** Records of one log line: the record itself, or the records inside a retained frame. */
function records(line) {
  const d = tryJSON(line);
  if (!d) return [];
  if (Array.isArray(d.children)) return d.children.map((c) => tryJSON(c?.record_json)).filter(Boolean);
  return [d];
}

function tokens(u, provider) {
  const cached = num(u.cached_tokens);
  const cacheRead = u.cache_read_tokens != null ? num(u.cache_read_tokens) : cached;
  const cacheWrite = num(u.cache_write_tokens);
  const beside = provider === "anthropic" || u.cache_read_tokens != null || u.cache_write_tokens != null;
  const prompt = u.prompt_tokens != null ? num(u.prompt_tokens) : num(u.input_tokens) + (beside ? cacheRead + cacheWrite : 0);
  return { input: Math.max(0, prompt - cacheRead - cacheWrite), cacheRead, cacheWrite, output: num(u.output_tokens) };
}

export async function collect(sink) {
  const base = root();
  const logs = walk(base, (n) => n === "session.jsonl");
  const byRoot = new Map(); // root session dir -> [{ file, main }]
  for (const file of logs) {
    const rel = path.relative(base, file).split(path.sep);
    if (rel.length < 5) continue; // YYYY/MM/DD/<id>/.../session.jsonl
    const dir = path.join(base, ...rel.slice(0, 4));
    if (!byRoot.has(dir)) byRoot.set(dir, []);
    byRoot.get(dir).push({ file, main: rel.length === 5 });
  }

  const seen = new Set(); // model_completed record ids: a fork or rewind may carry its source's records
  // oldest first (ids are UUIDv7): a record shared with a fork counts toward the session it came from
  for (const [dir, files] of [...byRoot].sort(([a], [b]) => (path.basename(a) < path.basename(b) ? -1 : 1))) {
    const session = path.basename(dir);
    files.sort((a, b) => b.main - a.main); // main log first: it names the workspace and provider
    let cwd = null, rootProvider = null;
    for (const { file, main } of files) {
      let provider = rootProvider, model = null;
      for await (const line of lines(file)) {
        for (const r of records(line)) {
          const p = r.payload;
          if (!p || typeof p !== "object") continue;
          if (r.payload_type === "runtime.session.metadata") {
            provider = p.record?.provider_id || provider;
            if (main) { cwd = p.record?.workspace_root || cwd; rootProvider = provider; }
            continue;
          }
          if (r.payload_type !== "runtime.session" || p.kind !== "run" || !p.event) continue;
          const e = p.event, ts = Math.floor(num(r.recorded_at) / 1000);
          if (!ts) continue;
          if (typeof e.model === "string" && e.model && e.model !== "same-as-main") model = e.model;
          if (e.kind === "model_completed" && e.usage) {
            if (r.id && seen.has(r.id)) continue;
            if (r.id) seen.add(r.id);
            const t = tokens(e.usage, provider);
            if (t.input + t.cacheRead + t.cacheWrite + t.output > 0) sink.usage({ source: id, ts, model, session, cwd, ...t }); // the offline echo provider reports zeros
          } else if (e.kind === "assistant_tool_calls_committed" && Array.isArray(e.tool_calls)) {
            for (const c of e.tool_calls) if (c?.name) sink.tool({ source: id, ts, name: c.name });
          } else if (main && e.kind === "started" && typeof e.prompt === "string") {
            const text = e.prompt.trim();
            if (text && !text.startsWith("<")) sink.prompt({ source: id, ts, session, cwd, text });
          }
        }
      }
    }
  }
  return { files: logs.length };
}
