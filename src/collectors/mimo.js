// MiMo Code (Xiaomi, github.com/XiaomiMiMo/MiMo-Code; npm @mimo-ai/cli, binary `mimo`; desktop app shares the store) is an
// OpenCode fork: $XDG_DATA_HOME/mimocode (default ~/.local/share/mimocode on every OS), v1 tables session/message/part in
// mimocode.db on latest/beta/prod builds, mimocode-<channel>.db otherwise; MIMOCODE_DB overrides (absolute, or relative to
// the data dir). Checked against @mimo-ai/cli 0.1.18. Task-tool subagents run inside the parent session (their brief is
// a user message with task_id); sessions imported from Claude Code / Codex / OpenCode are skipped (see opencode.js).
import path from "node:path";
import { opencodeCollector, xdgLayout } from "./opencode.js";

export const id = "mimo-code";
export const label = "MiMo Code";

export const collect = opencodeCollector(id, () => {
  const layout = xdgLayout("mimocode", /^mimocode(-[\w.-]+)?\.db$/);
  const env = process.env.MIMOCODE_DB?.trim();
  if (env && env !== ":memory:") layout.dbs = [...new Set([...layout.dbs, path.isAbsolute(env) ? env : path.join(layout.base, env)])];
  return layout;
});
