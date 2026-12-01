/** JSON that is safe to drop inside a <script> tag. Runtime-agnostic (Node + Workers). */
export function safeJSON(obj) {
  return JSON.stringify(obj).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}
