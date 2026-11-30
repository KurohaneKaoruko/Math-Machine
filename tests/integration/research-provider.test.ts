import assert from "node:assert/strict";
import test from "node:test";
import { runResearchEngine } from "../../src/research/epoch.js";
import { researchConcurrency } from "../../src/research/concurrency.js";
import { parseRetryAfter, researchProviderHealth } from "../../src/research/provider-health.js";
import { ResearchStore } from "../../src/storage/research-store.js";
import { researchEngineDriver, researchEngineFixture } from "../fixtures/research-engine.js";
import type { DriverFactory } from "../../src/workflow/solve.js";

test("consecutive 429/5xx batches retain finite retries, release all tokens in cooldown, obey Retry-After and automatically recover in the same epoch", async () => {
  const { store, problem } = researchEngineFixture({}, undefined, { retry: { maxAttempts: 2, baseDelayMs: 10 } });
  let now = Date.now(), calls = 0; const dispatches: number[] = [], waits: number[] = [], cooldowns: number[] = [];
  const regular = researchEngineDriver(store, 1, false, "provider-offline-fixture");
  const driverFactory: DriverFactory = (task, context) => {
    const driver = regular(task, context), stream = driver.streamFn;
    driver.streamFn = async (model, input, request) => {
      calls++; dispatches.push(now);
      if (calls <= 4) {
        await request?.onResponse?.({ status: calls < 3 ? 429 : 503, headers: calls === 4 ? { "retry-after": "1200" } : {} }, model);
        throw new Error(calls < 3 ? "rate limited" : "service unavailable");
      }
      return stream(model, input, request);
    }; return driver;
  };
  try {
    await runResearchEngine(store, { driverFactory, now: () => now, sleep: async milliseconds => {
      waits.push(milliseconds);
      if (store.head().lifecycle === "waiting_retry") {
        const health = researchProviderHealth(store)!; cooldowns.push(health.consecutiveFailures);
        assert.equal(store.head().suspensionReason, "provider_cooldown");
        const tokens = researchConcurrency(store), releases = await Promise.all([tokens.roles, tokens.models, tokens.workers].flatMap(semaphore => Array.from({ length: semaphore.limit }, () => semaphore.acquire()))); releases.forEach(release => release());
        assert.equal(store.head().clock.runningSince, null);
      }
      now += milliseconds;
    } });
    assert.equal(store.head().lifecycle, "completed"); assert.equal(store.head().epochNumber, 1); assert.equal(calls, 12); assert.equal(store.usage("global", problem.runId).modelRequests, 12);
    assert.deepEqual(cooldowns, [1, 2]); assert.equal(waits[0], 10); assert.ok(waits[1]! >= 60000); assert.equal(waits[2], 10); assert.ok(waits[3]! >= 1200000); assert.ok(dispatches[4]! - dispatches[3]! >= 1200000);
    assert.equal(researchProviderHealth(store)!.consecutiveFailures, 0); assert.equal(store.list({ kind: "attempt" }).filter(record => record.data.executionStatus === "failed").length, 4); store.audit();
  } finally { store.close(); }
});
test("a recreated writer preserves the committed cooldown and failure exponent instead of probing early or allocating a new epoch", async () => {
  let { store } = researchEngineFixture({}, undefined, { retry: { maxAttempts: 1, baseDelayMs: 0 } });
  let now = Date.now(), calls = 0, woke = false; const directory = store.directory;
  const make: DriverFactory = (task, context) => {
    const driver = researchEngineDriver(store, 1, false, "provider-restart-fixture")(task, context), stream = driver.streamFn;
    driver.streamFn = async (model, input, request) => { calls++; if (calls <= 2) { await request?.onResponse?.({ status: 503, headers: {} }, model); throw new Error("service unavailable"); } return stream(model, input, request); }; return driver;
  };
  try {
    // 睡眠回调模拟进程退出边界：原写者关闭后由新仓库读取同一已提交状态。
    const sentinel = new Error("fixture_process_exit");
    await assert.rejects(runResearchEngine(store, { driverFactory: make, now: () => now, sleep: async () => { store.close(); throw sentinel; } }));
    store = new ResearchStore(directory); store.audit(); const prior = researchProviderHealth(store)!; assert.equal(prior.consecutiveFailures, 1); assert.equal(calls, 1); const wake = prior.nextWakeAt!;
    await runResearchEngine(store, { driverFactory: make, now: () => now, sleep: async milliseconds => {
      assert.equal(calls, woke ? 2 : 1); if (!woke) { assert.equal(now + milliseconds, wake); woke = true; } else assert.equal(researchProviderHealth(store)!.consecutiveFailures, 2);
      now += milliseconds;
    } });
    assert.ok(woke); assert.equal(store.head().lifecycle, "completed"); assert.equal(store.head().epochNumber, 1); assert.equal(calls, 10); store.audit();
  } finally { store.close(); }
});
test("Retry-After parsing rejects malformed times and treats a legal server time as a floor, not a capped local suggestion", () => {
  const now = Date.UTC(2026, 10, 30);
  assert.equal(parseRetryAfter("1200", now), now + 1200000); assert.equal(parseRetryAfter(new Date(now + 60000).toUTCString(), now), now + 60000);
  for (const value of ["-1", "junk", "9999999999999999999999999999", new Date(now - 1000).toUTCString()]) assert.equal(parseRetryAfter(value, now), null);
});
