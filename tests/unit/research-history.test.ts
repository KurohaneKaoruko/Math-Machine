import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as yieldImmediate } from "node:timers/promises";
import test from "node:test";
import { ResearchStore, type ResearchHistoryPage } from "../../src/storage/research-store.js";
import { researchHead } from "../fixtures/research.js";

function open(runId = "run-research") { const store = new ResearchStore(mkdtempSync(join(tmpdir(), "mm-research-history-"))); store.initialize(researchHead(runId)); return store; }
test("history pages keep an immutable watermark while current records are updated", () => {
  const store = open();
  try {
    for (let i = 1; i <= 5; i++) store.transact("note", {}, tx => { tx.put("note", `n${i}`, { branchId: "b", text: `note${i}` }); });
    const first = store.history({ kind: "note", branchId: "b", limit: 2 }); assert.ok(first.nextCursor);
    store.transact("later", {}, tx => { tx.put("note", "n1", { branchId: "b", text: "changed" }); tx.put("note", "new", { branchId: "b", text: "new" }); });
    const all = [...first.records]; let cursor: string | null = first.nextCursor;
    while (cursor) { const page: ResearchHistoryPage = store.history({ kind: "note", branchId: "b", limit: 2, cursor }); assert.equal(page.stateVersion, first.stateVersion); all.push(...page.records); cursor = page.nextCursor; }
    assert.deepEqual(all.map(r => r.id), ["n1", "n2", "n3", "n4", "n5"]);
    assert.equal(all[0]!.data.text, "note1"); assert.equal(store.history({ kind: "note" }).records.length, 7);
    assert.throws(() => store.history({ kind: "note", branchId: "other", cursor: first.nextCursor! }), /scope/);
    assert.throws(() => store.history({ cursor: "malformed" }), /cursor/);
    assert.throws(() => store.history({ limit: 1000 }), /query/);
    const other = open("run-other");
    try { assert.throws(() => other.history({ kind: "note", branchId: "b", cursor: first.nextCursor! }), /scope/); } finally { other.close(); }
  } finally { store.close(); }
});
test("ordinary research views read bounded indexed records and never copy the database", () => {
  const store = open();
  try {
    for (let i = 0; i < 300; i++) store.transact("note", {}, tx => tx.put("note", `n${i}`, { branchId: "b", i }));
    const before = readdirSync(store.directory).sort(), reader = new ResearchStore(store.directory, { readOnly: true });
    try {
      const reads = reader.metrics.rowsRead;
      const view = reader.readView(r => ({ head: r.head(), notes: r.list({ kind: "note", limit: 5 }) }));
      assert.equal(view.notes.length, 5); assert.equal(view.head.counts.records, 300);
      assert.ok(reader.metrics.rowsRead - reads <= 25, `rows=${reader.metrics.rowsRead - reads}`);
      assert.deepEqual(readdirSync(store.directory).sort(), before);
      assert.throws(() => reader.readView(async () => {}), /Async/);
    } finally { reader.close(); }
  } finally { store.close(); }
});
test("a reader sees matching head and records while an actual writer process commits", { timeout: 15000 }, async () => {
  const store = open(), directory = store.directory;
  store.transact("seed", {}, tx => { tx.put("note", "n", { i: 0 }); tx.head.epochNumber = 0; }); store.close();
  const code = `import { ResearchStore } from './dist/src/storage/research-store.js';
    const store = new ResearchStore(process.argv[1]); process.send('ready');
    process.once('message',async()=>{for(let i=1;i<=100;i++){store.transact('tick',{},tx=>{tx.put('note','n',{i});tx.head.epochNumber=i}); await new Promise(r=>setImmediate(r));}store.close();process.disconnect();});`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", code, directory], { stdio: ["ignore", "ignore", "pipe", "ipc"] });
  let stderr = ""; child.stderr!.on("data", chunk => { stderr += chunk; });
  const done = new Promise<number | null>((resolve, reject) => { child.once("error", reject); child.once("exit", resolve); });
  await Promise.race([new Promise<void>(resolve => child.once("message", () => resolve())), done.then(code => { throw new Error(`Writer exited before ready: ${code}: ${stderr}`); })]);
  const reader = new ResearchStore(directory, { readOnly: true }); child.send("start");
  try {
    for (let i = 0; i < 100; i++) {
      const view = reader.readView(r => ({ head: r.head(), note: r.get("note", "n")! }));
      assert.equal(view.head.epochNumber, view.note.data.i); await yieldImmediate();
    }
    assert.equal(await done, 0, stderr); assert.equal(reader.head().epochNumber, 100);
  } finally { reader.close(); if (child.exitCode === null) child.kill("SIGKILL"); }
});
