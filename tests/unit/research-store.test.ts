import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ResearchStore, type ResearchTransaction } from "../../src/storage/research-store.js";
import { RunStore } from "../../src/storage/store.js";
import { researchHead } from "../fixtures/research.js";

function open() { const store = new ResearchStore(mkdtempSync(join(tmpdir(), "mm-research-store-"))); store.initialize(researchHead()); return store; }
test("research transactions persist only changed records, revisions, relations and a durable cursor", () => {
  const store = open();
  try {
    store.transact("scheduled", {}, tx => {
      tx.put("route", "route-1", { runId: tx.head.runId, id: "route-1", status: "ready" }, 0);
      tx.put("task", "task-1", { runId: tx.head.runId, id: "task-1", routeId: "route-1", status: "pending" }, 0);
      tx.link("task", "task-1", "route", "route", "route-1");
      tx.head.epochNumber = 1; tx.head.currentEpochId = "epoch-1";
    });
    assert.equal(store.head().counts.records, 3); assert.equal(store.head().counts.tasks, 1);
    assert.equal(store.head().epochNumber, 1); assert.equal(store.list({ kind: "task", routeId: "route-1" }).length, 1);
    store.transact("task_done", {}, tx => tx.put("task", "task-1", { ...tx.get("task", "task-1")!.data, status: "succeeded" }, 1));
    assert.equal(store.get("task", "task-1")!.revision, 2);
    assert.equal((store.db.prepare("SELECT COUNT(*) AS count FROM record_versions").get() as { count: number }).count, 4);
    assert.equal(store.commits().at(-1)!.changes.length, 1);
    assert.throws(() => store.transact("stale", {}, tx => tx.put("task", "task-1", {}, 1)), /version conflict/);
  } finally { store.close(); }
});
test("research transactions roll back changes, cursors and events on errors, async callbacks or version conflict", () => {
  const store = open();
  try {
    const before = store.head();
    assert.throws(() => store.transact("failed", {}, tx => { tx.put("note", "note-1", { text: "not committed" }); tx.head.epochNumber++; throw new Error("injected"); }), /injected/);
    assert.throws(() => store.transact("async", {}, async () => {}), /Async/);
    assert.throws(() => store.transact("invalid_result", {}, () => () => {}), /JSON/);
    assert.throws(() => store.transact("stale", {}, () => {}, { expectedStateVersion: 0 }), /version conflict/);
    assert.deepEqual(store.head(), before); assert.equal(store.get("note", "note-1"), null); assert.equal(store.commits().length, 1);
  } finally { store.close(); }
});
test("an escaped transaction cannot mutate records after its commit", () => {
  const store = open(); let escaped!: ResearchTransaction;
  try {
    store.transact("capture", {}, tx => { escaped = tx; });
    const before = store.head();
    assert.throws(() => escaped.put("note", "late", {}), /closed/);
    store.transact("next_transaction", {}, () => { assert.throws(() => escaped.put("note", "late", {}), /closed/); });
    assert.equal(store.get("note", "late"), null); assert.equal(store.head().stateVersion, before.stateVersion + 1);
  } finally { store.close(); }
});
test("unique research actions are idempotent and reject a different payload", () => {
  const store = open(); let calls = 0;
  try {
    const initialVersion = store.head().stateVersion;
    const execute = () => store.transact("open_epoch", { epoch: 1 }, tx => { calls++; tx.head.epochNumber = 1; return { id: "epoch-1" }; }, { actionKey: "open-epoch-1", expectedStateVersion: initialVersion });
    assert.equal(execute().duplicate, false); const version = store.head().stateVersion;
    assert.equal(execute().duplicate, true); assert.equal(calls, 1); assert.equal(store.head().stateVersion, version);
    assert.throws(() => store.transact("open_epoch", { epoch: 2 }, () => null, { actionKey: "open-epoch-1" }), /payload conflict/);
  } finally { store.close(); }
});
test("research identity, original records and schema 1 databases are never silently overwritten", () => {
  const store = open();
  try {
    store.transact("problem_added", {}, tx => tx.put("problem", "problem-1", { original: "x".repeat(50000) }, 0));
    assert.equal(store.get("problem", "problem-1")!.data.original.length, 50000);
    assert.throws(() => store.transact("rewrite", {}, tx => tx.put("problem", "problem-1", { original: "weaker" })), /Immutable/);
    assert.throws(() => store.transact("identity", {}, tx => { tx.head.runId = "other"; }), /Immutable/);
    assert.throws(() => store.transact("foreign", {}, tx => tx.put("task", "t", { runId: "other" })), /scope/);
    const reader = new ResearchStore(store.directory, { readOnly: true });
    try { assert.equal(reader.head().stateVersion, store.head().stateVersion); assert.throws(() => reader.transact("write", {}, () => {}), /Read-only/); } finally { reader.close(); }
  } finally { store.close(); }
  const directory = mkdtempSync(join(tmpdir(), "mm-old-schema-")), legacy = new RunStore(directory); legacy.initialize({ runId: "old" }); legacy.close();
  const before = readFileSync(join(directory, "run.sqlite"));
  assert.throws(() => new ResearchStore(directory), /no implicit migration/);
  assert.deepEqual(readFileSync(join(directory, "run.sqlite")), before);
});
test("research observers see only committed sanitized events and cannot roll them back", () => {
  const store = open(); let observed = 0;
  try {
    store.onCommit = event => { assert.equal(store.head().stateVersion, event.sequence); observed++; throw new Error("consumer failed"); };
    store.transact("safe", { apiKey: "not-persisted" }, tx => tx.put("note", "n", { summary: "public", thinking: "private" }));
    assert.equal(observed, 1); assert.equal(store.commits().at(-1)!.payload && (store.commits().at(-1)!.payload as any).apiKey, "[REDACTED]");
    assert.equal(store.get("note", "n")!.data.thinking, "[REDACTED]");
  } finally { store.close(); }
});
