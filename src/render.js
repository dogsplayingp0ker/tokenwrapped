import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { safeJSON } from "./render-core.js";

export { safeJSON };
const TEMPLATE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "template", "wrapped.html");

export function render(payload, template = fs.readFileSync(TEMPLATE, "utf8")) {
  return template.replace("__TW_DATA__", () => safeJSON(payload));
}
