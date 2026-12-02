// Every collector, in the order the CLI reads them. Each one: { id, label, collect(sink) }.
import * as claude from "./claude.js";
import * as codex from "./codex.js";
import * as cursor from "./cursor.js";
import * as gemini from "./gemini.js";
import * as opencode from "./opencode.js";
import * as omp from "./omp.js";
import * as piFamily from "./pi-family.js";
import * as cline from "./cline.js";
import * as mimo from "./mimo.js";
import * as qwen from "./qwen.js";
import * as kimi from "./kimi.js";
import * as vibe from "./vibe.js";
import * as copilot from "./copilot.js";
import * as openhands from "./openhands.js";
import * as hermes from "./hermes.js";
import * as openclaw from "./openclaw.js";
import * as goose from "./goose.js";
import * as amp from "./amp.js";
import * as factory from "./factory.js";
import * as grok from "./grok.js";
import * as crush from "./crush.js";
import * as zed from "./zed.js";
import * as zcode from "./zcode.js";
import * as dsh from "./dsh.js";
import * as muse from "./muse.js";
import * as mux from "./mux.js";
import * as codebuddy from "./codebuddy.js";
import * as commandcode from "./commandcode.js";
import * as devin from "./devin.js";
import * as junie from "./junie.js";
import * as warp from "./warp.js";
import * as forge from "./forge.js";
import * as jcode from "./jcode.js";

export { claude };

export const COLLECTORS = [
  claude, codex, cursor, gemini, copilot, amp, factory, grok, dsh, muse, devin, junie, warp,
  cline, cline.roo, cline.kilo, opencode, mimo, qwen, kimi, vibe, zed, zcode, crush, goose,
  openhands, hermes, openclaw, omp, omp.pi, ...piFamily.collectors, mux, claude.openclaude, codebuddy, commandcode,
  forge, jcode,
];

/** Display name for every source id a collector can emit (Gemini's collector emits two). */
export const SOURCE_LABEL = {
  ...Object.fromEntries(COLLECTORS.map((c) => [c.id, c.label])),
  "gemini-cli": "Gemini CLI", antigravity: "Antigravity",
};
