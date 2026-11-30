import assert from "node:assert/strict";
import test from "node:test";
import { parseConfig } from "../../src/runtime/config.js";
import { resolveExecutionPolicy, UNLIMITED_RESEARCH_LIMITS } from "../../src/research/policy.js";
import { defaultBudget } from "../../src/runtime/budget.js";

const base = { schemaVersion: 1, runRoot: "runs", provider: { mode: "mock" } };
test("research defaults continuous with finite local bounds and no implicit lifetime bounds", () => {
  const policy = resolveExecutionPolicy(parseConfig(base), "research");
  assert.equal(policy.mode, "continuous");
  assert.deepEqual(policy.budget.global, UNLIMITED_RESEARCH_LIMITS);
  assert.deepEqual(policy.budget.branch, UNLIMITED_RESEARCH_LIMITS);
  assert.equal(policy.epoch.planningRounds, 2); assert.equal(policy.epoch.modelRequests, 48);
  assert.equal(policy.epoch.toolExecutions, 24); assert.equal(policy.epoch.activeTimeLimitMs, 120000);
  assert.equal(policy.epoch.maxRoleTurns, 12); assert.equal(policy.allowUnboundedSpend, false);
  assert.equal(policy.activeTimeLimitMs, null); assert.equal(policy.deadline, null);
  assert.equal(policy.context.maxBytes, 65536); assert.equal(policy.storage.minFreeBytes, 67108864);
});
test("solve and evaluation remain bounded and explicit bounded research retains finite defaults", () => {
  const config = parseConfig(base);
  for (const operation of ["solve", "evaluate"] as const) assert.deepEqual(resolveExecutionPolicy(config, operation).budget, defaultBudget());
  const bounded = parseConfig({ ...base, execution: { mode: "bounded" } });
  assert.equal(resolveExecutionPolicy(bounded, "research").mode, "bounded");
  assert.deepEqual(resolveExecutionPolicy(bounded, "research").budget, defaultBudget());
  const continuous = parseConfig({ ...base, execution: { mode: "continuous" } });
  assert.equal(resolveExecutionPolicy(continuous, "evaluate").mode, "bounded");
  assert.throws(() => resolveExecutionPolicy(continuous, "solve"), /requires research/);
});
test("explicit cumulative limits, deadlines and existing maxPlanningRounds keep their meanings", () => {
  const budget = defaultBudget(); budget.global.modelRequests = 7;
  const config = parseConfig({ ...base, budget, maxPlanningRounds: 3, activeTimeLimitMs: 120000, deadline: "2026-12-01T00:00:00Z", execution: { epoch: { modelRequests: 4 }, allowUnboundedSpend: true } });
  const policy = resolveExecutionPolicy(config, "research");
  assert.deepEqual(policy.budget, budget); assert.equal(policy.epoch.planningRounds, 3);
  assert.equal(policy.epoch.modelRequests, 4); assert.equal(policy.activeTimeLimitMs, 120000);
  assert.equal(policy.deadline, config.deadline); assert.equal(policy.allowUnboundedSpend, true);
  policy.budget.global.modelRequests = 999;
  assert.equal(config.budget!.global.modelRequests, 7);
});
test("local limits and memory capacities cannot be infinite or malformed", () => {
  for (const execution of [
    { mode: "forever" }, { epoch: { planningRounds: null } }, { epoch: { modelRequests: 0 } },
    { context: { maxBytes: 1 } }, { context: { readLimit: 100 } }, { storage: { minFreeBytes: -1 } },
    { maxActiveRoutes: 0 }, { allowUnboundedSpend: "yes" }, { cooldown: { baseMs: 600000, maxMs: 60000 } },
  ]) assert.throws(() => parseConfig({ ...base, execution }));
  assert.throws(() => parseConfig({ ...base, deadline: "invalid" }));
  const config = parseConfig({ ...base, execution: { context: { maxRecords: 64 }, storage: { maxStorageBytes: 100000000 }, epoch: { planningRounds: 4 } } });
  assert.equal(resolveExecutionPolicy(config, "research").context.maxRecords, 64);
  assert.equal(resolveExecutionPolicy(config, "research").storage.maxStorageBytes, 100000000);
  assert.equal(resolveExecutionPolicy(config, "research").epoch.planningRounds, 4);
});
