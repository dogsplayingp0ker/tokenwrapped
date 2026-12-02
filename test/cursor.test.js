// Regression: node:sqlite's iterator doesn't keep its statement alive, so a statement that becomes unreachable
// mid-loop gets finalized by GC ("statement has been finalized"). Force GC while reading a big Cursor DB.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { read } from "../src/collectors/cursor.js";

test("cursor read() survives garbage collection mid-iteration", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("create table cursorDiskKV (key text unique on conflict replace, value blob)");
  db.prepare("insert into cursorDiskKV values (?, ?)").run("composerData:c1", JSON.stringify({ createdAt: Date.UTC(2026, 0, 1), modelConfig: { modelName: "gpt-5" } }));
  const ins = db.prepare("insert into cursorDiskKV values (?, ?)");
  const N = 20000;
  db.exec("begin");
  for (let i = 0; i < N; i++) ins.run(`bubbleId:c1:b${i}`, JSON.stringify({ type: 1, text: `prompt ${i}`, createdAt: Date.UTC(2026, 0, 1) + i * 1000 }));
  db.exec("commit");

  const gc = globalThis.gc ?? (() => { throw new Error("run with --expose-gc"); });
  let prompts = 0;
  const sink = { prompt: () => { if (++prompts % 500 === 0) { new Array(2e5).fill({}); gc(); } }, usage() {}, tool() {} };
  read(db, sink);
  assert.equal(prompts, N);
});
