import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { research, resume, startResume, requestControl, inspect, demoDriverFactory, defaultBudget, readConfiguration } from "../../src/api/index.js";
import { equation } from "../fixtures/problems.js";
import { ResearchStore } from "../../src/storage/research-store.js";
import { RunLock } from "../../src/storage/lock.js";

test("public resume requires explicit cumulative grants, retains usage and identity through inactive pause, and rejects a second writer", { timeout: 15000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), "mm-public-grant-")), budget = defaultBudget(); budget.global.modelRequests = 0;
  const waiting = await research({ directory, problem: equation, driverFactory: demoDriverFactory, budget }); assert.ok(waiting.schemaVersion === 2); assert.equal(waiting.lifecycle, "awaiting_resource");
  const version = waiting.stateVersion, grant = { schemaVersion: 1, runId: waiting.runId, grantId: "public-grant", expectedVersion: 0, budget: { ...budget, global: { ...budget.global, modelRequests: 40 } } };
  await assert.rejects(resume({ directory, driverFactory: demoDriverFactory, resourceGrant: { ...grant, expectedVersion: 99 } }), /version conflict/); assert.equal(inspect(directory).stateVersion, version);
  const noGrant = await resume({ directory, driverFactory: () => { throw new Error("must not request a driver without authorization"); } }); assert.ok(noGrant.schemaVersion === 2); assert.equal(noGrant.lifecycle, "awaiting_resource"); assert.equal(noGrant.usage.global.modelRequests, 0);
  await requestControl(directory, "pause"); assert.equal(inspect(directory).lifecycle, "paused"); assert.equal(inspect(directory).exportStatus.current, true);
  const lock = new RunLock(directory); try { await assert.rejects(resume({ directory, driverFactory: demoDriverFactory, resourceGrant: grant }), /active writer/); } finally { lock.release(); }
  const final = await startResume({ directory, driverFactory: demoDriverFactory, resourceGrant: grant }).result;
  assert.ok(final.schemaVersion === 2); assert.equal(final.lifecycle, "completed"); assert.equal(final.runId, waiting.runId); assert.deepEqual(final.originalProblem, waiting.originalProblem); assert.equal(final.authorizationVersion, 1); assert.ok(final.usage.global.planningRounds >= waiting.usage.global.planningRounds); assert.ok(final.usage.global.modelRequests > 0); assert.equal(inspect(directory).exportStatus.current, true);
  const store = new ResearchStore(directory, { readOnly: true }); try { store.audit(); assert.equal(store.list({ kind: "authorization" }).length, 2); assert.deepEqual(store.get("authorization", "authorization-1")!.data.policy.budget, grant.budget); } finally { store.close(); }
});
test("public explicit same-source credential repair resumes a blocked provider without automatic fallback or a paid validation request", { timeout: 15000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), "mm-provider-public-resume-")); let calls = 0;
  const blocked = await research({ directory, problem: equation, activeTimeLimitMs: 10000, retry: { maxAttempts: 1, baseDelayMs: 0 }, driverFactory: (task, context) => {
    const driver = demoDriverFactory(task, context); driver.streamFn = async (model, _input, request) => { calls++; await request?.onResponse?.({ status: 401, headers: {} }, model); throw new Error("unauthorized offline transport"); }; return driver;
  } }); assert.equal(blocked.lifecycle, "awaiting_input"); assert.equal(calls, 1);
  const unchanged = await resume({ directory, driverFactory: () => { throw new Error("missing credentials"); } }); assert.equal(unchanged.lifecycle, "awaiting_input"); assert.equal(calls, 1);
  await assert.rejects(resume({ directory, driverFactory: (task, context) => { const driver = demoDriverFactory(task, context); return { ...driver, model: { ...driver.model, id: "different-model" } }; } }), /Provider\/model\/origin mismatch/);
  const repaired = await resume({ directory, driverFactory: demoDriverFactory }); assert.ok(repaired.schemaVersion === 2); assert.equal(repaired.lifecycle, "completed"); assert.equal(repaired.runId, blocked.runId); assert.equal(calls, 1); assert.ok(repaired.usage.global.modelRequests > 1); assert.equal((readConfiguration(directory) as any).provider.mode, "mock");
});
test("real CLI pause, resource-grant resume and inspection retain one continuous run without budget reset", { timeout: 15000 }, () => {
  const root = mkdtempSync(join(tmpdir(), "mm-cli-grant-")), config = join(root, "config.json"), budget = defaultBudget(); budget.global.modelRequests = 0;
  writeFileSync(config, JSON.stringify({ schemaVersion: 1, runRoot: root, provider: { mode: "mock" }, budget }));
  const run = (...args: string[]) => { const result = spawnSync(process.execPath, ["dist/src/cli/main.js", ...args, "--json"], { encoding: "utf8", timeout: 10000 }); assert.equal(result.error, undefined); return { code: result.status, value: JSON.parse(result.stdout) }; };
  const waiting = run("research", "--config", config, "--problem-file", resolve("examples/new-harness/equation.json")); assert.equal(waiting.code, 4);
  assert.equal(run("resume", waiting.value.directory).code, 4);
  const paused = run("inspect", waiting.value.directory, "--control", "pause"); assert.equal(paused.code, 0); assert.equal(paused.value.lifecycle, "paused"); assert.ok(paused.value.stateVersion > waiting.value.stateVersion);
  const path = join(root, "grant.json"); writeFileSync(path, JSON.stringify({ schemaVersion: 1, grantId: "cli-grant", expectedVersion: 0, runId: waiting.value.runId, budget: { ...budget, global: { ...budget.global, modelRequests: 40 } } }));
  const final = run("resume", waiting.value.directory, "--resource-grant", path); assert.equal(final.code, 0, final.value.error); assert.equal(final.value.runId, waiting.value.runId); assert.equal(final.value.authorizationVersion, 1); assert.ok(final.value.usage.global.planningRounds >= waiting.value.usage.global.planningRounds); assert.equal(run("inspect", waiting.value.directory, "--audit").code, 0);
});
test("a validated explicit storage grant can open the recovery writer when the old storage ceiling is already exhausted", { timeout: 15000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), "mm-storage-public-grant-")), budget = defaultBudget(); budget.global.modelRequests = 0;
  const waiting = await research({ directory, problem: equation, driverFactory: demoDriverFactory, budget, execution: { storage: { maxStorageBytes: 4 * 1024 * 1024, minFreeBytes: 0 } } }); assert.ok(waiting.schemaVersion === 2); assert.equal(waiting.lifecycle, "awaiting_resource");
  writeFileSync(join(directory, "retained-capacity-fixture.bin"), Buffer.alloc(5 * 1024 * 1024));
  const grant = { schemaVersion: 1, grantId: "explicit-storage", expectedVersion: 0, runId: waiting.runId, storage: { maxStorageBytes: null, minFreeBytes: 0 }, budget: { ...budget, global: { ...budget.global, modelRequests: 40 } } };
  const final = await resume({ directory, driverFactory: demoDriverFactory, resourceGrant: grant }); assert.ok(final.schemaVersion === 2); assert.equal(final.lifecycle, "completed"); assert.equal(final.authorizationVersion, 1); assert.equal(final.runId, waiting.runId);
});
