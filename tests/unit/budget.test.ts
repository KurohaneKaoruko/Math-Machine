import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { RunStore } from "../../src/storage/store.js";
import { defaultBudget, reserve, settle, consumed } from "../../src/runtime/budget.js";
test("two concurrent branches race for one global execution; dual reservations are atomic and settlement is idempotent", async () => {
  const store = new RunStore(mkdtempSync(join(tmpdir(), "mm-budget-")));
  const budget = defaultBudget(); budget.global.toolExecutions = 1;
  store.initialize({ budget }); let started = 0;
  const results = await Promise.allSettled(["b1", "b2"].map(async branch => {
    const id = reserve(store, branch, "math_tool", { toolExecutions: 1, tokens: 20, timeMs: 100, costUsd: 0.2 }); started++; await Promise.resolve();
    settle(store, id, { tokens: 3, timeMs: 10, costUsd: 0.1 }, "actual"); settle(store, id, { tokens: 0, costUsd: 0 }, "duplicate"); return id;
  }));
  assert.equal(started, 1); assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.deepEqual(consumed(store.snapshot()), { planningRounds: 0, modelRequests: 0, toolExecutions: 1, tokens: 3, timeMs: 10, costUsd: 0.1 });
  assert.ok(Object.values(consumed(store.snapshot())).every(n => n >= 0)); store.verify(); store.close();
});
