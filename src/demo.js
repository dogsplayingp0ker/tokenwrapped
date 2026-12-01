// Fake-but-plausible data for designing slides and for the landing page. Seeded, so it's stable.
export function demoPayload(year = new Date().getFullYear()) {
  let seed = 42;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const daily = {};
  const months = new Array(12).fill(0);
  for (let t = new Date(year, 0, 1); t.getFullYear() === year; t.setDate(t.getDate() + 1)) {
    const m = t.getMonth(), ramp = 0.35 + m / 14, weekend = [0, 6].includes(t.getDay()) ? 0.45 : 1;
    if (rnd() < 0.2 + ramp * 0.55 * weekend) {
      const v = Math.round((rnd() ** 2) * 9e7 * ramp * weekend + 2e6);
      daily[`${year}-${String(m + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`] = v;
      months[m] += v;
    }
  }
  const big = Object.entries(daily).sort((a, b) => b[1] - a[1])[0];
  daily[big[0]] = Math.round(big[1] * 1.8); months[+big[0].slice(5, 7) - 1] += Math.round(big[1] * .8);
  const tokens = months.reduce((a, b) => a + b, 0);
  const hours = [6, 3, 1, 0, 0, 0, 1, 3, 8, 22, 30, 34, 20, 26, 38, 41, 36, 30, 18, 15, 24, 33, 29, 17];
  return {
    stats: {
      version: 1, year, name: "Alex", generatedAt: new Date().toISOString(),
      totals: { tokens, output: Math.round(tokens * 0.012), input: Math.round(tokens * .03), cacheRead: Math.round(tokens * .9), cacheWrite: Math.round(tokens * .058),
        cacheRate: .9, prompts: 8412, toolCalls: 91233, sessions: 1288, activeDays: Object.keys(daily).length, longestStreak: 23, models: 9, projects: 31,
        wordsWritten: Math.round(tokens * 0.009), novels: +((tokens * 0.009) / 90000).toFixed(1) },
      daily, months, hours, weekdays: [310, 1500, 1610, 1580, 1490, 1320, 602],
      clock: { peakHour: 15, type: "Golden-hour builder", nightShare: .17, weekendShare: .108 },
      sources: [
        { id: "claude-code", label: "Claude Code", tokens: Math.round(tokens * .64), sessions: 902, tokensKnown: true },
        { id: "codex", label: "Codex", tokens: Math.round(tokens * .27), sessions: 288, tokensKnown: true },
        { id: "cursor", label: "Cursor", tokens: Math.round(tokens * .09), sessions: 71, tokensKnown: true },
        { id: "antigravity", label: "Antigravity", tokens: 0, sessions: 27, tokensKnown: false },
      ],
      models: [
        { id: "claude-opus-5-5", label: "Claude Opus 5.5", provider: "Anthropic", tokens: Math.round(tokens * .41) },
        { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", provider: "Anthropic", tokens: Math.round(tokens * .2) },
        { id: "gpt-5.2-codex", label: "GPT-5.2 Codex", provider: "OpenAI", tokens: Math.round(tokens * .19) },
        { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", provider: "Anthropic", tokens: Math.round(tokens * .07) },
        { id: "gemini-3-pro", label: "Gemini 3 Pro", provider: "Google", tokens: Math.round(tokens * .05) },
      ],
      providers: [{ provider: "Anthropic", tokens: tokens * .68 }, { provider: "OpenAI", tokens: tokens * .27 }, { provider: "Google", tokens: tokens * .05 }],
      projects: [
        { name: "tokenwrapped", tokens: tokens * .18, sessions: 140, days: 22 }, { name: "payments-api", tokens: tokens * .15, sessions: 201, days: 61 },
        { name: "dotfiles", tokens: tokens * .07, sessions: 88, days: 40 }, { name: "garden-planner", tokens: tokens * .06, sessions: 54, days: 19 },
        { name: "blog", tokens: tokens * .04, sessions: 39, days: 17 },
      ],
      tools: [{ name: "Bash", calls: 31022 }, { name: "Read", calls: 22870 }, { name: "Edit", calls: 15118 }, { name: "Grep", calls: 8001 }, { name: "WebFetch", calls: 1290 }],
      biggestDay: { date: big[0], tokens: daily[big[0]], prompts: 211, sessions: 17, project: "payments-api" },
      longestSession: { hours: 9.4, source: "Claude Code", project: "payments-api", date: big[0], prompts: 88 },
    },
    insights: {
      persona: { title: "The Patient Architect", line: "You plan first, prompt second, and let the agents do the typing." },
      themes: [
        { emoji: "💳", label: "Rebuilt the payments core", blurb: "Webhooks, retries, idempotency keys. Then the same thing again, but correct." },
        { emoji: "🧰", label: "Dotfiles, forever", blurb: "Your shell config got more love than most products do." },
        { emoji: "🌱", label: "A garden planner", blurb: "Side quest: frost dates, companion planting, a lot of SVG." },
        { emoji: "🎁", label: "This very wrapped", blurb: "You taught a CLI to read every transcript you ever wrote." },
      ],
      months: [
        { month: 1, headline: "new year, new dotfiles" }, { month: 2, headline: "first real agent workflow" }, { month: 3, headline: "payments rewrite begins" },
        { month: 4, headline: "idempotency keys everywhere" }, { month: 5, headline: "met Codex, stayed for the diffs" }, { month: 6, headline: "garden planner side quest" },
        { month: 7, headline: "quiet month, big refactor" }, { month: 8, headline: "subagents, fanned out" }, { month: 9, headline: "webhook retries, again" },
        { month: 10, headline: "launch week chaos" }, { month: 11, headline: "the great test cleanup" }, { month: 12, headline: "built tokenwrapped" },
      ],
      biggestDay: "Launch day: chasing a webhook race condition across three services until it finally went green.",
      funFacts: ["You said “ok now” 412 times. The agents always obliged.", "Your agents ran Bash more than you ran it yourself.", "23 days straight in March. No days off for the payments core."],
      openingLine: "Every agent, every model, every 'one more prompt'.",
      signoff: "Same time next year? Bring the agents.",
    },
    url: "https://tokenwrapped.com/demo",
  };
}
