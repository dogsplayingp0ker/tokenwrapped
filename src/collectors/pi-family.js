// Forks of pi / omp that keep the session JSONL format omp.js reads, each under its own home.
//   Senpi        ~/.senpi/agent/sessions/<cwd-slug>/<ISO>_<uuid>.jsonl   ($SENPI_CODING_AGENT_SESSION_DIR, $SENPI_CODING_AGENT_DIR)
//   OmO          ~/.omo/agent/sessions/…  (oh-my-openagent's standalone `omo`, the Senpi engine rebranded; $OMO_…)
//                Senpi/OmO sub-agents are ordinary sessions whose header has spawnedBy: {parentSessionId, rootSessionId}.
//   Kimchi       ~/.config/kimchi/harness/sessions/<cwd-slug>/…  ($KIMCHI_CODING_AGENT_DIR). Sub-agents are sibling files
//                whose header names parentSession (a file path) and whose second entry is custom "kimchi:subagent-session".
//                Format verified against Kimchi v1.43.4 source; no live run (it needs a Kimchi account).
//   Gajae-Code   ~/.gjc/agent/sessions/v2-<digest>/<ISO>_<uuid>.jsonl, sub-agents nested omp-style ($GJC_CODING_AGENT_DIR,
//                $GJC_CONFIG_DIR; on Linux $XDG_DATA_HOME/gjc/sessions once `gjc config init-xdg` created it).
//   Prime Agent  ~/.prime/agent/sessions/<uuid>.jsonl, flat ($PRIME_AGENT_SESSION_DIR, $PRIME_AGENT_CODING_AGENT_DIR).
//                RLM sub-agents: ~/.prime/agent/session-artifacts/<parentSessionId>/<childId>/<uuid>.jsonl, header
//                {parentSession, rlmDepth > 0}. Side calls are custom "model_usage" rows {data: {usage, provider, modelId}};
//                compaction and branch_summary rows carry the summarizer's usage.
// Forks copy earlier entries verbatim (same id and timestamp), as in omp.
import fs from "node:fs";
import path from "node:path";
import { HOME, walk, lines, tryJSON, num } from "../util.js";
import { sessionCollector, uuidOf, bareModel, contentText } from "./omp.js";

const envDir = (name) => (process.env[name] ? path.resolve(HOME, process.env[name]) : null);
const uniq = (dirs) => [...new Set(dirs.filter(Boolean))];

/** The first `n` JSON lines of a file; headers are short, so 16 KB is plenty. */
function head(file, n) {
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(16384);
    const text = buf.toString("utf8", 0, fs.readSync(fd, buf, 0, buf.length, 0));
    return text.split("\n", n).map(tryJSON);
  } catch { return []; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

function jsonlIn(dir) {
  try { return fs.readdirSync(dir).filter((n) => n.endsWith(".jsonl")).sort().map((n) => path.join(dir, n)); } catch { return []; }
}

const subdirs = (dir) => {
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name)); } catch { return []; }
};

/**
 * omp's reader for forks whose sub-agents are top-level session files: `parentOf(header, secondEntry)` returns the
 * parent session id ("" when the parent is unknown) or null for a root session. Child tokens move to the root session;
 * child prompts (briefs written by the parent agent) are dropped.
 */
function rootedCollector(source, roots, parentOf) {
  const collect = sessionCollector(source, roots);
  return async (sink) => {
    const parent = new Map();
    for (const root of roots()) {
      for (const dir of subdirs(root)) {
        for (const file of jsonlIn(dir)) {
          const [h, second] = head(file, 2);
          const p = h?.type === "session" && h.id ? parentOf(h, second) : null;
          if (p != null) parent.set(h.id, p);
        }
      }
    }
    const rootOf = (s) => { for (let i = 0; i < 64 && parent.get(s); i++) s = parent.get(s); return s; };
    return collect({
      usage: (e) => { if (parent.has(e.session)) e.session = rootOf(e.session); sink.usage(e); },
      prompt: (e) => { if (!parent.has(e.session)) sink.prompt(e); },
      tool: (e) => sink.tool(e),
    });
  };
}

const spawnedBy = (h) => (h.spawnedBy ? h.spawnedBy.rootSessionId || h.spawnedBy.parentSessionId || "" : null);

function brandRoots(prefix, configDir) {
  return () => uniq([
    envDir(`${prefix}_CODING_AGENT_SESSION_DIR`),
    envDir(`${prefix}_CODING_AGENT_DIR`) && path.join(envDir(`${prefix}_CODING_AGENT_DIR`), "sessions"),
    path.join(HOME, configDir, "agent", "sessions"),
  ]);
}

export const senpi = { id: "senpi", label: "Senpi", collect: rootedCollector("senpi", brandRoots("SENPI", ".senpi"), spawnedBy) };
export const omo = { id: "omo", label: "OmO", collect: rootedCollector("omo", brandRoots("OMO", ".omo"), spawnedBy) };

export const kimchi = {
  id: "kimchi",
  label: "Kimchi",
  collect: rootedCollector(
    "kimchi",
    () => uniq([envDir("KIMCHI_CODING_AGENT_DIR"), path.join(HOME, ".config", "kimchi", "harness")]).map((d) => path.join(d, "sessions")),
    (h, second) => (second?.type === "custom" && second.customType === "kimchi:subagent-session"
      ? (h.parentSession ? uuidOf(path.basename(h.parentSession)) : "") : null),
  ),
};

function gjcRoots() {
  const agent = envDir("GJC_CODING_AGENT_DIR");
  const xdg = process.platform === "linux" && envDir("XDG_DATA_HOME");
  return uniq([
    agent && path.join(agent, "sessions"),
    xdg && path.join(xdg, "gjc", "sessions"),
    path.join(HOME, process.env.GJC_CONFIG_DIR || ".gjc", "agent", "sessions"),
  ]);
}

export const gajaeCode = { id: "gajae-code", label: "Gajae-Code", collect: sessionCollector("gajae-code", gjcRoots) };

// ---- Prime Agent: flat session files and RLM children under session-artifacts ----

async function primeCollect(sink) {
  const source = "prime-agent";
  const agentDir = envDir("PRIME_AGENT_CODING_AGENT_DIR") || path.join(HOME, ".prime", "agent");
  const sessionDirs = uniq([envDir("PRIME_AGENT_SESSION_DIR"), path.join(agentDir, "sessions")]);
  const artifactDirs = uniq([agentDir, ...sessionDirs.map(path.dirname)].map((d) => path.join(d, "session-artifacts")));

  const top = sessionDirs.flatMap(jsonlIn); // uuidv7 names sort oldest first, so a fork's copies count toward its source
  const parent = new Map();                 // child session id -> parent session id
  const children = [];
  for (const dir of artifactDirs) {
    for (const file of walk(dir, (n) => /^[0-9a-f]{8}-[0-9a-f-]{27}\.jsonl$/.test(n))) {
      const [h] = head(file, 1);
      if (h?.type !== "session" || !h.id) continue;
      parent.set(h.id, h.parentSession ? path.basename(h.parentSession, ".jsonl") : "");
      children.push(file);
    }
  }
  const rootOf = (s) => { for (let i = 0; i < 64 && parent.get(s); i++) s = parent.get(s); return s; };

  const seen = new Set();
  for (const file of [...top, ...children.sort()]) {
    let session = path.basename(file, ".jsonl"), cwd = null, model = null, child = false;
    for await (const line of lines(file)) {
      const d = tryJSON(line);
      if (!d) continue;
      if (d.type === "session") {
        session = d.id || session; cwd = d.cwd || null;
        child = parent.has(session);
        if (child) session = rootOf(session);
        continue;
      }
      if (d.type === "model_change") { model = d.modelId || model; continue; }
      const ts = Date.parse(d.timestamp);
      if (!ts) continue;
      const m = d.type === "message" ? d.message : null;
      let u = null, served = null;
      if (m?.role === "assistant") { u = m.usage; served = m.model; }
      else if (d.type === "custom" && d.customType === "model_usage") { u = d.data?.usage; served = d.data?.modelId; }
      else if (d.type === "compaction" || d.type === "branch_summary") { u = d.usage; served = d.modelId || model; }
      else if (m?.role === "user" && !child) {
        const key = `${d.id}|${d.timestamp}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const text = contentText(m.content).trim();
        if (text && !text.startsWith("<")) sink.prompt({ source, ts, session, cwd, text });
        continue;
      } else continue;
      const key = `${d.id}|${d.timestamp}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (u) {
        sink.usage({ source, ts, model: bareModel(served), session, cwd,
          input: num(u.input), cacheRead: num(u.cacheRead), cacheWrite: num(u.cacheWrite), output: num(u.output) });
      }
      if (Array.isArray(m?.content)) {
        for (const b of m.content) if (b?.type === "toolCall" && b.name) sink.tool({ source, ts, name: b.name });
      }
    }
  }
  return { files: top.length + children.length };
}

export const primeAgent = { id: "prime-agent", label: "Prime Agent", collect: primeCollect };

export const collectors = [primeAgent, senpi, omo, kimchi, gajaeCode];
