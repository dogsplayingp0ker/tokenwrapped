// Turns raw events from the collectors into the numbers on the slides.
// Everything here is deterministic: the agent writes the words, never the numbers.
import { dayKey, normModel, prettyModel, providerOf, projectName, scrub } from "./util.js";

const SOURCE_LABEL = {
  "claude-code": "Claude Code", codex: "Codex", cursor: "Cursor", "gemini-cli": "Gemini CLI", antigravity: "Antigravity",
};

export class Aggregator {
  constructor(year) {
    this.year = year;
    this.start = new Date(year, 0, 1).getTime();
    this.end = new Date(year + 1, 0, 1).getTime();
    this.days = new Map();      // day -> { tokens, output, prompts, sessions:Set, projects:Map }
    this.models = new Map();    // model -> { tokens, output, sessions:Set }
    this.sources = new Map();   // source -> { tokens, output, sessions:Set, prompts, steps }
    this.projects = new Map();  // name -> { tokens, sessions:Set, days:Set }
    this.tools = new Map();
    this.sessions = new Map();  // key -> { source, first, last, tokens, project }
    this.hours = new Array(24).fill(0);
    this.weekdays = new Array(7).fill(0);
    this.months = new Array(12).fill(0);
    this.totals = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, prompts: 0, toolCalls: 0 };
    this.prompts = [];          // for the agent digest only — never published
  }
  inYear(ts) { return ts >= this.start && ts < this.end; }
  src(s) {
    if (!this.sources.has(s)) this.sources.set(s, { tokens: 0, output: 0, sessions: new Set(), prompts: 0, steps: 0 });
    return this.sources.get(s);
  }
  day(ts) {
    const k = dayKey(ts);
    if (!this.days.has(k)) this.days.set(k, { tokens: 0, output: 0, prompts: 0, sessions: new Set(), projects: new Map() });
    return this.days.get(k);
  }
  touchSession(source, session, ts, project, tokens = 0) {
    if (!session) return;
    const key = `${source}:${session}`;
    let s = this.sessions.get(key);
    if (!s) this.sessions.set(key, (s = { source, first: ts, last: ts, tokens: 0, project, prompts: 0, active: 0, seen: ts }));
    // active time: sum of gaps under 30 min, so resuming a session days later doesn't count the gap
    const gap = ts - s.seen;
    if (gap > 0 && gap < 30 * 60e3) s.active += gap;
    s.seen = ts;
    s.first = Math.min(s.first, ts); s.last = Math.max(s.last, ts); s.tokens += tokens;
    if (project && !s.project) s.project = project;
    this.src(source).sessions.add(key);
    this.day(ts).sessions.add(key);
    return key;
  }

  usage(e) {
    if (!this.inYear(e.ts)) return;
    const tokens = e.input + e.cacheRead + e.cacheWrite + e.output;
    if (!tokens) return;
    const t = this.totals;
    t.input += e.input; t.cacheRead += e.cacheRead; t.cacheWrite += e.cacheWrite; t.output += e.output;
    const project = projectName(e.cwd);
    const key = this.touchSession(e.source, e.session, e.ts, project, tokens);

    const d = this.day(e.ts);
    d.tokens += tokens; d.output += e.output;
    if (project) d.projects.set(project, (d.projects.get(project) || 0) + tokens);

    const s = this.src(e.source); s.tokens += tokens; s.output += e.output;

    const m = normModel(e.model);
    if (!this.models.has(m)) this.models.set(m, { tokens: 0, output: 0, sessions: new Set() });
    const mm = this.models.get(m); mm.tokens += tokens; mm.output += e.output; if (key) mm.sessions.add(key);

    if (project) {
      if (!this.projects.has(project)) this.projects.set(project, { tokens: 0, sessions: new Set(), days: new Set() });
      const p = this.projects.get(project); p.tokens += tokens; if (key) p.sessions.add(key); p.days.add(dayKey(e.ts));
    }
    this.months[new Date(e.ts).getMonth()] += tokens;
  }

  prompt(e) {
    if (!this.inYear(e.ts)) return;
    this.totals.prompts++;
    const project = projectName(e.cwd);
    const key = this.touchSession(e.source, e.session, e.ts, project);
    if (key) this.sessions.get(key).prompts++;
    this.src(e.source).prompts++;
    this.day(e.ts).prompts++;
    const d = new Date(e.ts);
    this.hours[d.getHours()]++;
    this.weekdays[d.getDay()]++;
    this.prompts.push({ ts: e.ts, source: e.source, session: key, project, text: e.text });
  }

  tool(e) {
    if (!this.inYear(e.ts)) return;
    this.totals.toolCalls++;
    const name = e.name.startsWith("mcp__") ? "mcp:" + e.name.split("__").pop() : e.name;
    this.tools.set(name, (this.tools.get(name) || 0) + 1);
  }

  session(e) {
    if (!this.inYear(e.ts)) return;
    this.touchSession(e.source, e.session, e.ts, null);
    this.src(e.source).steps += e.steps || 0;
  }

  finish({ name } = {}) {
    const t = this.totals;
    const totalTokens = t.input + t.cacheRead + t.cacheWrite + t.output;
    const dayList = [...this.days.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
    const active = dayList.filter(([, d]) => d.tokens > 0 || d.prompts > 0);

    // streaks
    let longest = 0, run = 0, prev = null, longestEnd = null;
    for (const [k] of active) {
      const cur = new Date(k + "T12:00:00");
      run = prev && (cur - prev) / 864e5 < 1.5 ? run + 1 : 1;
      if (run > longest) { longest = run; longestEnd = k; }
      prev = cur;
    }

    const biggest = active.reduce((best, cur) => (cur[1].tokens > (best?.[1].tokens ?? -1) ? cur : best), null);
    const sessions = [...this.sessions.values()];
    const longestSession = sessions.reduce((a, s) => (s.active > (a ? a.active : -1) ? s : a), null);

    const peakHour = this.hours.indexOf(Math.max(...this.hours));
    const night = [22, 23, 0, 1, 2, 3, 4].reduce((a, h) => a + this.hours[h], 0);
    const early = [5, 6, 7, 8].reduce((a, h) => a + this.hours[h], 0);
    const sumH = this.hours.reduce((a, b) => a + b, 0) || 1;
    const weekend = this.weekdays[0] + this.weekdays[6];
    const sumW = this.weekdays.reduce((a, b) => a + b, 0) || 1;
    const clockType = night / sumH > 0.25 ? "Night owl" : early / sumH > 0.18 ? "Early bird" : peakHour >= 9 && peakHour <= 17 ? "Nine-to-fiver" : "Golden-hour builder";

    const words = Math.round(t.output * 0.75);
    return {
      version: 1,
      year: this.year,
      name: name || null,
      generatedAt: new Date().toISOString(),
      totals: {
        tokens: totalTokens, output: t.output, input: t.input, cacheRead: t.cacheRead, cacheWrite: t.cacheWrite,
        cacheRate: totalTokens ? (t.cacheRead / (t.input + t.cacheRead + t.cacheWrite || 1)) : 0,
        prompts: t.prompts, toolCalls: t.toolCalls, sessions: this.sessions.size,
        activeDays: active.length, longestStreak: longest, longestStreakEnd: longestEnd,
        models: this.models.size, projects: this.projects.size,
        wordsWritten: words, novels: +(words / 90000).toFixed(1),
      },
      daily: Object.fromEntries(active.map(([k, d]) => [k, d.tokens])),
      months: this.months,
      hours: this.hours,
      weekdays: this.weekdays,
      clock: { peakHour, type: clockType, nightShare: +(night / sumH).toFixed(3), weekendShare: +(weekend / sumW).toFixed(3) },
      sources: [...this.sources.entries()].map(([k, s]) => ({
        id: k, label: SOURCE_LABEL[k] || k, tokens: s.tokens, output: s.output, sessions: s.sessions.size, prompts: s.prompts, steps: s.steps,
        tokensKnown: k !== "antigravity",
      })).filter((s) => s.sessions || s.tokens).sort((a, b) => b.tokens - a.tokens || b.sessions - a.sessions),
      models: [...this.models.entries()].filter(([m]) => m !== "unknown" || this.models.size === 1).map(([m, v]) => ({
        id: m, label: prettyModel(m), provider: providerOf(m), tokens: v.tokens, output: v.output, sessions: v.sessions.size,
      })).sort((a, b) => b.tokens - a.tokens).slice(0, 8),
      providers: Object.entries([...this.models.entries()].reduce((acc, [m, v]) => {
        const p = providerOf(m); acc[p] = (acc[p] || 0) + v.tokens; return acc;
      }, {})).map(([provider, tokens]) => ({ provider, tokens })).sort((a, b) => b.tokens - a.tokens),
      projects: [...this.projects.entries()].map(([n, p]) => ({ name: n, tokens: p.tokens, sessions: p.sessions.size, days: p.days.size }))
        .sort((a, b) => b.tokens - a.tokens).slice(0, 6),
      tools: [...this.tools.entries()].map(([n, c]) => ({ name: n, calls: c })).sort((a, b) => b.calls - a.calls).slice(0, 6),
      biggestDay: biggest ? {
        date: biggest[0], tokens: biggest[1].tokens, prompts: biggest[1].prompts, sessions: biggest[1].sessions.size,
        project: [...biggest[1].projects.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null,
      } : null,
      longestSession: longestSession ? {
        hours: +(longestSession.active / 36e5).toFixed(1), source: SOURCE_LABEL[longestSession.source] || longestSession.source,
        project: longestSession.project || null, date: dayKey(longestSession.first), prompts: longestSession.prompts,
      } : null,
      firstPrompt: this.prompts.length ? { date: dayKey(Math.min(...this.prompts.map((p) => p.ts))) } : null,
    };
  }

  /** A privacy-limited sample of prompts for the local agent. Scrubbed, truncated, spread evenly across the year. */
  digest(stats, limit = 500) {
    const firstPerSession = new Map();
    for (const p of this.prompts.sort((a, b) => a.ts - b.ts)) if (p.session && !firstPerSession.has(p.session)) firstPerSession.set(p.session, p);
    let rows = [...firstPerSession.values()];
    if (rows.length > limit) { const step = rows.length / limit; rows = Array.from({ length: limit }, (_, i) => rows[Math.floor(i * step)]); }
    const bd = stats.biggestDay?.date;
    const bigDay = bd ? this.prompts.filter((p) => dayKey(p.ts) === bd).slice(0, 40) : [];
    const fmt = (p) => `${dayKey(p.ts)} [${SOURCE_LABEL[p.source] || p.source}${p.project ? " · " + p.project : ""}] ${scrub(p.text)}`;
    return { sessions: rows.map(fmt), biggestDay: bigDay.map(fmt) };
  }
}
