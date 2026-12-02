// Shared by the CLI and the server. Rebuilds the payload from an allow-list, so
// unknown fields, oversized strings and non-numbers never make it onto a hosted page.
const str = (v, n) => (typeof v === "string" ? v.replace(/https?:\/\/\S+/g, "").replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n) : "");
const nul = (v, n) => (typeof v === "string" && v ? str(v, n) : null);
const int = (v, max = 1e15) => (Number.isFinite(+v) ? Math.max(0, Math.min(max, Math.round(+v))) : 0);
const flt = (v, max = 1e6) => (Number.isFinite(+v) ? Math.max(0, Math.min(max, +v)) : 0);
const arr = (v, n) => (Array.isArray(v) ? v.slice(0, n) : []);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const day = (v) => (typeof v === "string" && DAY.test(v) ? v : null);

export function sanitizeInsights(raw) {
  const j = raw && typeof raw === "object" ? raw : {};
  return {
    persona: { title: str(j.persona?.title, 32), line: str(j.persona?.line, 110) },
    themes: arr(j.themes, 5).map((t) => ({ emoji: str(t?.emoji, 4), label: str(t?.label, 28), blurb: str(t?.blurb, 90) })).filter((t) => t.label),
    months: arr(j.months, 12).map((m) => ({ month: Math.min(12, Math.max(1, int(m?.month, 12))), headline: str(m?.headline, 48) })).filter((m) => m.headline),
    biggestDay: str(j.biggestDay, 120),
    funFacts: arr(j.funFacts, 3).map((f) => str(f, 110)).filter(Boolean),
    openingLine: str(j.openingLine, 70),
    totalHeadline: str(j.totalHeadline, 60),
    signoff: str(j.signoff, 90),
  };
}

export function sanitizeStats(s) {
  if (!s || typeof s !== "object") throw new Error("missing stats");
  const year = int(s.year, 2100);
  if (year < 2020) throw new Error("bad year");
  const t = s.totals || {};
  const daily = {};
  for (const [k, v] of Object.entries(s.daily || {}).slice(0, 366)) if (day(k) && k.startsWith(String(year))) daily[k] = int(v);
  const nums = (a, n) => Array.from({ length: n }, (_, i) => int(a?.[i]));
  return {
    version: 1, year, name: nul(s.name, 24), generatedAt: nul(s.generatedAt, 30),
    totals: {
      tokens: int(t.tokens), output: int(t.output), input: int(t.input), cacheRead: int(t.cacheRead), cacheWrite: int(t.cacheWrite), unsplit: int(t.unsplit),
      cacheRate: flt(t.cacheRate, 1), prompts: int(t.prompts), toolCalls: int(t.toolCalls), sessions: int(t.sessions),
      activeDays: int(t.activeDays, 366), longestStreak: int(t.longestStreak, 366), longestStreakEnd: day(t.longestStreakEnd),
      models: int(t.models, 999), projects: int(t.projects, 9999), wordsWritten: int(t.wordsWritten), novels: flt(t.novels, 1e9),
    },
    daily, months: nums(s.months, 12), hours: nums(s.hours, 24), weekdays: nums(s.weekdays, 7),
    clock: { peakHour: int(s.clock?.peakHour, 23), type: str(s.clock?.type, 24) || "Builder", nightShare: flt(s.clock?.nightShare, 1), weekendShare: flt(s.clock?.weekendShare, 1) },
    sources: arr(s.sources, 8).map((x) => ({ id: str(x?.id, 24), label: str(x?.label, 24), tokens: int(x?.tokens), output: int(x?.output), sessions: int(x?.sessions), prompts: int(x?.prompts), steps: int(x?.steps), tokensKnown: x?.tokensKnown !== false })),
    models: arr(s.models, 8).map((x) => ({ id: str(x?.id, 48), label: str(x?.label, 40), provider: str(x?.provider, 16), tokens: int(x?.tokens), output: int(x?.output), sessions: int(x?.sessions) })),
    providers: arr(s.providers, 10).map((x) => ({ provider: str(x?.provider, 16), tokens: int(x?.tokens) })),
    projects: arr(s.projects, 6).map((x) => ({ name: str(x?.name, 40), tokens: int(x?.tokens), sessions: int(x?.sessions), days: int(x?.days, 366) })).filter((p) => p.name),
    tools: arr(s.tools, 6).map((x) => ({ name: str(x?.name, 32), calls: int(x?.calls) })).filter((t) => t.name),
    biggestDay: s.biggestDay && day(s.biggestDay.date) ? { date: day(s.biggestDay.date), tokens: int(s.biggestDay.tokens), prompts: int(s.biggestDay.prompts), sessions: int(s.biggestDay.sessions), project: nul(s.biggestDay.project, 40) } : null,
    longestSession: s.longestSession ? { hours: flt(s.longestSession.hours, 1e4), source: str(s.longestSession.source, 24), project: nul(s.longestSession.project, 40), date: day(s.longestSession.date), prompts: int(s.longestSession.prompts) } : null,
    firstPrompt: s.firstPrompt && day(s.firstPrompt.date) ? { date: day(s.firstPrompt.date) } : null,
    coverage: s.coverage ? {
      allTimeTokens: int(s.coverage.allTimeTokens),
      sources: arr(s.coverage.sources, 8).map((c) => ({ id: str(c?.id, 24), label: str(c?.label, 24), from: day(c?.from), to: day(c?.to), activityFrom: day(c?.activityFrom), activityTo: day(c?.activityTo),
        yearTokens: int(c?.yearTokens), allTimeTokens: int(c?.allTimeTokens), allTimeFrom: day(c?.allTimeFrom), note: str(c?.note, 160) })).filter((c) => c.label),
    } : null,
    method: s.method ? { year: str(s.method.year, 40), timezone: str(s.method.timezone, 48), tokens: str(s.method.tokens, 120) } : null,
  };
}

export const ACCENTS = ["green", "blue", "purple", "orange", "pink", "mono"];

export function sanitizePayload(p) {
  const accent = ACCENTS.includes(p?.theme?.accent) ? p.theme.accent : "green";
  return { stats: sanitizeStats(p?.stats), insights: sanitizeInsights(p?.insights), theme: { accent } };
}
