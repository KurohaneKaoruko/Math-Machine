import assert from "node:assert/strict";
import test from "node:test";
import { researchEngineFixture, researchEngineDriver } from "../fixtures/research-engine.js";
import { researchSnapshot } from "../../src/research/snapshot.js";
import { observeResearch } from "../../src/research/observation.js";
import { runResearchEngine } from "../../src/research/epoch.js";

test("five-second bounded progress heartbeats are observations, never mathematical progress or committed activity", async () => {
  const { store } = researchEngineFixture(); let tick: () => void = () => {}, events = 0;
  try {
    const before = researchSnapshot(store), version = store.head().stateVersion;
    const observer = observeResearch(store, event => { events++; assert.equal(Object.isFrozen(event.snapshot), true); assert.equal(event.snapshot.lastProgressAt, null); assert.equal(event.snapshot.mathematicalOutcome, "unresolved"); assert.ok(event.snapshot.remainingObligations.length); assert.equal("percentage" in event.snapshot, false); throw new Error("订阅者故意失败"); }, (callback, ms) => { assert.equal(ms, 5000); tick = callback; return () => {}; });
    tick(); tick(); observer.stop(); assert.equal(events, 3); assert.equal(store.head().stateVersion, version); assert.deepEqual(researchSnapshot(store), before);
    await runResearchEngine(store, { driverFactory: researchEngineDriver(store, 1), onProgress: () => { throw new Error("订阅失败不能终止研究"); } });
    assert.equal(store.head().lifecycle, "completed"); const done = researchSnapshot(store); assert.equal(done.remainingObligations.length, 0); assert.ok(done.lastProgressAt); store.audit();
  } finally { store.close(); }
});
test("snapshot size and reads are independent of irrelevant history, while history count retains every revision", () => {
  const { store } = researchEngineFixture();
  try {
    const start = store.metrics.rowsRead; const initial = researchSnapshot(store), reads = store.metrics.rowsRead - start;
    for (let i = 0; i < 1500; i += 100) store.transact("snapshot_history_fixture", {}, tx => { for (let j = i; j < i + 100; j++) tx.put("scope_status", `archive-${j}`, { runId: tx.head.runId, text: "历史".repeat(100) }, 0); });
    const next = store.metrics.rowsRead, snapshot = researchSnapshot(store); assert.equal(store.metrics.rowsRead - next, reads); assert.ok(Buffer.byteLength(JSON.stringify(snapshot)) < 16000); assert.equal(snapshot.history.count, initial.history.count + 1500); assert.equal(snapshot.counts.tasks, 0); store.audit();
  } finally { store.close(); }
});
