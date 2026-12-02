// Hands a privacy-limited digest to whichever local agent the user already has
// (Claude Code → Codex → Gemini CLI) and asks for the *words* of the Wrapped as strict JSON.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sanitizeInsights } from "./validate.js";

const AGENTS = [
  { id: "claude", bin: "claude", args: () => ["-p", "--output-format", "text"], label: "Claude Code" },
  { id: "codex", bin: "codex", args: (out) => ["exec", "--skip-git-repo-check", "--sandbox", "read-only", "--output-last-message", out, "-"], label: "Codex" },
  { id: "gemini", bin: "gemini", args: () => ["-p", "Follow the instructions in the input above and reply with only the JSON object."], label: "Gemini CLI" },
];

const has = (bin) => spawnSync(process.platform === "win32" ? "where" : "which", [bin], { stdio: "ignore" }).status === 0;

export function pickAgent(preferred) {
  const list = preferred ? AGENTS.filter((a) => a.id === preferred) : AGENTS;
  return list.find((a) => has(a.bin)) || null;
}

export function buildPrompt(stats, digest) {
  const numbers = {
    year: stats.year, totals: stats.totals, clock: stats.clock,
    sources: stats.sources.map((s) => ({ label: s.label, tokens: s.tokens, sessions: s.sessions })),
    models: stats.models.map((m) => ({ label: m.label, tokens: m.tokens })),
    projects: stats.projects.map((p) => p.name), tools: stats.tools, biggestDay: stats.biggestDay, months: stats.months,
  };
  return `You are writing the copy for someone's "tokenwrapped" — a Spotify-Wrapped-style year-in-review of how they used AI coding agents in ${stats.year}.

Below are (1) exact stats computed from their local transcripts and (2) the first message of a sample of their sessions, oldest first.
Read them, find the real story of their year, and write warm, specific, witty copy — like Spotify Wrapped, not like a corporate report.

RULES
- Output ONLY a JSON object matching the schema below. No markdown fences, no commentary. Do not use any tools.
- Never invent numbers. If you mention a number, it must come from the stats.
- This will be published on a public web page that their employer, coworkers and family might see. Do NOT include: names of people or companies they work with, emails, URLs, file paths, secrets, client names, or anything that looks private or embarrassing.
- Leave out sensitive life topics entirely, even if they are a big part of the transcripts: job searching / interviews / salaries / resignations, health, money and personal finances, relationships, legal matters, immigration, politics, religion. Pick other themes instead.
- Project codenames from the stats list are OK. When unsure, leave it out. Self-deprecating jokes about the *user* (e.g. their laptop being slow) are fine; jokes about anyone else are not.
- Be specific about *what* they built and *how* they work. Prefer concrete themes ("taught a CLI to read transcripts") over vague ones ("worked on software").
- Short. Every string has a hard character limit; stay under it.

SCHEMA
{
  "persona": { "title": "2-4 word archetype, e.g. 'The Midnight Refactorer' (<=32 chars)", "line": "why, one sentence (<=110 chars)" },
  "themes": [ { "emoji": "one emoji", "label": "<=28 chars", "blurb": "<=90 chars" } ],          // 3 to 5 items, biggest first
  "months": [ { "month": 1-12, "headline": "<=48 chars" } ],                                       // only months with activity, max 12
  "biggestDay": "what they were doing on their biggest day, one sentence (<=120 chars)",
  "funFacts": [ "<=110 chars" ],                                                                    // exactly 3, playful, grounded in the stats/prompts
  "openingLine": "a one-line hook for the intro slide (<=70 chars)",
  "totalHeadline": "a punchy headline shown above their total token count, specific to them and their scale; the number itself appears below it, so don't repeat it (<=60 chars, e.g. 'You didn’t just use AI this year. You fed it.')",
  "signoff": "a closing line for the final slide (<=90 chars)",
  "hideProjects": [ "exact names from STATS.projects that should not be public: hints at sensitive topics above, contains a person's or employer's/client's name, or is a meaningless branch/temp folder name" ]
}

STATS
${JSON.stringify(numbers)}

SESSION OPENERS (date [agent · project] first message)
${digest.sessions.join("\n")}

PROMPTS FROM THEIR BIGGEST DAY (${stats.biggestDay?.date ?? "n/a"})
${digest.biggestDay.join("\n")}
`;
}

function extractJSON(text) {
  const a = text.indexOf("{"), b = text.lastIndexOf("}");
  if (a < 0 || b <= a) throw new Error("agent did not return JSON");
  return JSON.parse(text.slice(a, b + 1));
}

export async function generateInsights(agent, prompt, { onTick } = {}) {
  const outFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tokenwrapped-")), "last.txt");
  const text = await new Promise((resolve, reject) => {
    // Run the agent as a fresh top-level process: if tokenwrapped is started from a terminal inside Claude Code,
    // the inherited CLAUDECODE marker would make `claude -p` act as a nested session.
    const env = { ...process.env }; delete env.CLAUDECODE; delete env.CLAUDE_CODE_ENTRYPOINT;
    const child = spawn(agent.bin, agent.args(outFile), { stdio: ["pipe", "pipe", "pipe"], cwd: os.tmpdir(), env });
    let out = "", err = "";
    const tick = onTick && setInterval(onTick, 1000);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("close", (code) => {
      if (tick) clearInterval(tick);
      if (code !== 0) {
        // some CLIs print their error to stdout (claude -p: "Not logged in · Please run /login"), so show both
        const why = [err.trim(), out.trim()].filter(Boolean).join("\n").slice(-400) || "no output";
        const hint = /log ?in|auth|api key|credential/i.test(why) ? `\n  → sign in to ${agent.label} first (run \`${agent.bin}\` and log in), or skip the story step with --no-agent` : "";
        return reject(new Error(`${agent.label} exited with ${code}: ${why}${hint}`));
      }
      resolve(agent.id === "codex" && fs.existsSync(outFile) ? fs.readFileSync(outFile, "utf8") : out);
    });
    child.stdin.end(prompt);
  });
  fs.rmSync(path.dirname(outFile), { recursive: true, force: true });
  const raw = extractJSON(text);
  const hideProjects = Array.isArray(raw.hideProjects) ? raw.hideProjects.filter((p) => typeof p === "string") : [];
  return { insights: sanitizeInsights(raw), hideProjects };
}

/** Drop project names the agent flagged, everywhere they appear. */
export function applyHidden(stats, names) {
  const hide = new Set(names);
  stats.projects = stats.projects.filter((p) => !hide.has(p.name));
  if (hide.has(stats.biggestDay?.project)) stats.biggestDay.project = null;
  if (hide.has(stats.longestSession?.project)) stats.longestSession.project = null;
  return stats;
}
