import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as yieldImmediate } from "node:timers/promises";
import test from "node:test";
import { parseConfig } from "../../src/runtime/config.js";
import { resolveExecutionPolicy } from "../../src/research/policy.js";
import { initializeResearchAuthorization } from "../../src/research/authorization.js";
import { checkResearchTime, epochActiveTime, MAX_TIMER_DELAY_MS, researchClockTransition, researchTimeSignal, ResearchTimeLimitError, waitResearchUntil } from "../../src/research/clock.js";
import { ResearchStore } from "../../src/storage/research-store.js";
import { researchHead } from "../fixtures/research.js";

function fixture(deadline = 20000) {
  const policy = resolveExecutionPolicy(parseConfig({ schemaVersion: 1, runRoot: "runs", provider: { mode: "mock" }, activeTimeLimitMs: 5000, deadline: new Date(deadline).toISOString(), execution: { epoch: { activeTimeLimitMs: 1000 } } }), "research");
  const store = new ResearchStore(mkdtempSync(join(tmpdir(), "mm-research-clock-"))); store.initialize(researchHead()); initializeResearchAuthorization(store, policy);
  store.transact("epoch", {}, tx => { tx.put("epoch", "e", { runId: tx.head.runId, activeMs: 0 }); tx.head.lifecycle = "running"; tx.head.currentEpochId = "e"; });
  return store;
}
test("active, epoch and summed call durations are separate; paused and cooling time does not accrue", () => {
  const store = fixture();
  try {
    researchClockTransition(store, true, "e", 100);
    store.transact("usage", {}, tx => { tx.reserve({ id: "r", branchId: "b", epochId: "e", kind: "worker", demand: { timeMs: 10000 } }); });
    researchClockTransition(store, false, "e", 400);
    for (const lifecycle of ["paused", "waiting_retry"] as const) {
      store.transact("wait", {}, tx => { tx.head.lifecycle = lifecycle; });
      store.readView(view => { const context = { head: view.head(), get: view.get }; checkResearchTime(context, "e", 10000); assert.equal(epochActiveTime(context, "e", 10000), 300); });
      assert.equal(store.head().clock.activeMs, 300);
    }
    assert.equal(store.usage("global", "run-research").timeMs, 10000);
    store.readView(view => assert.throws(() => checkResearchTime({ head: view.head(), get: view.get }, "e", 20000), /absolute_deadline/));
    store.transact("resume", {}, tx => { tx.head.lifecycle = "running"; }); researchClockTransition(store, true, "e", 11000);
    store.readView(view => assert.throws(() => checkResearchTime({ head: view.head(), get: view.get }, "e", 11700), error => error instanceof ResearchTimeLimitError && error.local));
    store.transact("cumulative_active", {}, tx => { tx.head.clock = { activeMs: 5000, runningSince: null }; });
    store.readView(view => assert.throws(() => checkResearchTime({ head: view.head(), get: view.get }, "e", 11700), /active_time_exhausted/));
    store.audit();
  } finally { store.close(); }
});
test("interrupted active intervals remain conservative across reopen rather than being reset", () => {
  const store = fixture(), directory = store.directory; researchClockTransition(store, true, "e", 100); store.close();
  const reopened = new ResearchStore(directory);
  try {
    researchClockTransition(reopened, false, "e", 900); assert.equal(reopened.head().clock.activeMs, 800);
    researchClockTransition(reopened, true, "e", 10000); researchClockTransition(reopened, false, "e", 10100);
    assert.equal(reopened.head().clock.activeMs, 900); reopened.audit();
  } finally { reopened.close(); }
});
test("long waits use segmented timers, recompute after early wake and are cancellable", async () => {
  let now = 0; const sleeps: number[] = [];
  await waitResearchUntil(MAX_TIMER_DELAY_MS + 5000, { now: () => now, sleep: async ms => { sleeps.push(ms); now += ms; } });
  assert.deepEqual(sleeps, [MAX_TIMER_DELAY_MS, 5000]);
  now = 0; let early = true;
  await waitResearchUntil(100, { now: () => now, sleep: async ms => { if (early) { now += 50; early = false; } else now += ms; } });
  assert.equal(now, 100);
  const stop = new AbortController(); now = 0;
  await assert.rejects(waitResearchUntil(100, { signal: stop.signal, now: () => now, sleep: async () => { stop.abort(new Error("cancel during cooldown")); } }), /cancel during cooldown/);
});
test("time signals preserve long absolute deadlines instead of aborting at the platform delay limit", async () => {
  const store = fixture(MAX_TIMER_DELAY_MS + 5000);
  try {
    const context = store.readView(view => ({ head: view.head(), get: view.get }));
    // 为纯定时器检查提供持久化的无活动时钟视图，不启动收费或 worker。
    let now = 0; const sleeps: number[] = [];
    const timer = researchTimeSignal(context, "e", { now: () => now, sleep: async ms => { sleeps.push(ms); now += ms; } });
    await yieldImmediate(); assert.equal(timer.signal.aborted, true); assert.deepEqual(sleeps, [MAX_TIMER_DELAY_MS, 5000]); timer.dispose();
    const outer = new AbortController(); const inactive = researchTimeSignal(context, "e", { signal: outer.signal, now: () => 0, sleep: async (_ms, signal) => new Promise((_resolve, reject) => signal!.addEventListener("abort", () => reject(signal!.reason), { once: true })) });
    outer.abort(new Error("stop")); assert.equal(inactive.signal.aborted, true); inactive.dispose();
  } finally { store.close(); }
});
