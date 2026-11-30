import assert from "node:assert/strict";
import test from "node:test";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { runResearchEngine } from "../../src/research/epoch.js";
import { researchProviderHealth } from "../../src/research/provider-health.js";
import { resumeResearchAfterProviderFix } from "../../src/research/provider-resume.js";
import { liveDriver } from "../../src/runtime/provider.js";
import { researchEngineDriver, researchEngineFixture } from "../fixtures/research-engine.js";
import type { DriverFactory } from "../../src/workflow/solve.js";
import { scriptedResearchDriver } from "../fixtures/research.js";

for (const status of [401, 403, 400]) test(`HTTP ${status} blocks after one accounted attempt until explicit same-source repair, without automatic retry or Mock fallback`, async () => {
  const { store, problem } = researchEngineFixture({}, undefined, { retry: { maxAttempts: 5, baseDelayMs: 0 } }); let repaired = false, requests = 0, sleeps = 0;
  const regular = researchEngineDriver(store, 1, false, `permanent-${status}`);
  const driverFactory: DriverFactory = (task, context) => {
    const driver = regular(task, context), stream = driver.streamFn;
    driver.streamFn = async (model, input, options) => { requests++; if (!repaired) { await options?.onResponse?.({ status, headers: {} }, model); throw new Error("fixture Provider rejected request"); } return stream(model, input, options); }; return driver;
  };
  try {
    await runResearchEngine(store, { driverFactory, sleep: async () => { sleeps++; } });
    assert.equal(store.head().lifecycle, "awaiting_input"); assert.equal(store.head().mathematicalOutcome, "unresolved"); assert.equal(store.head().terminationReason, null); assert.equal(requests, 1); assert.equal(sleeps, 0); assert.equal(store.usage("global", problem.runId).modelRequests, 1); assert.equal(researchProviderHealth(store)!.status, "blocked");
    const version = store.head().stateVersion; await runResearchEngine(store, { driverFactory }); assert.equal(requests, 1); assert.equal(store.head().stateVersion, version);
    const foreign = scriptedResearchDriver([], `permanent-${status}`); foreign.model = { ...foreign.model, provider: "foreign-fixture" };
    assert.throws(() => resumeResearchAfterProviderFix(store, foreign), /mismatch/); assert.equal(store.head().stateVersion, version);
    const changedOrigin = scriptedResearchDriver([], `permanent-${status}`); changedOrigin.origin = "live";
    assert.throws(() => resumeResearchAfterProviderFix(store, changedOrigin), /mismatch/); assert.equal(store.head().stateVersion, version);
    const changedModel = scriptedResearchDriver([], `permanent-${status}`); changedModel.model = { ...changedModel.model, id: "different-model" };
    assert.throws(() => resumeResearchAfterProviderFix(store, changedModel), /mismatch/); assert.equal(store.head().stateVersion, version);
    repaired = true;
    // 显式恢复检查不进行传输；真正网络行为在恢复后的 Pi 工具循环内。
    const driver = scriptedResearchDriver([], `permanent-${status}`);
    resumeResearchAfterProviderFix(store, driver); assert.equal(requests, 1);
    await runResearchEngine(store, { driverFactory }); assert.equal(store.head().lifecycle, "completed"); assert.equal(store.head().epochNumber, 1); assert.equal(requests, 9); store.audit();
  } finally { store.close(); }
});
test("missing live credentials suspends before request intent; only the sealed live identity can be explicitly repaired without any paid validation", async () => {
  const model = openaiProvider().getModels().find(model => model.api === "openai-responses")!, provider = { mode: "live" as const, provider: "openai" as const, model: model.id, apiKeyEnv: "MM_FIXTURE_CREDENTIAL", maxOutputTokens: 32, timeoutMs: 2000 };
  const { store, problem } = researchEngineFixture({ allowUnboundedSpend: true }, undefined, { provider }); let calls = 0;
  try {
    await runResearchEngine(store, { driverFactory: () => liveDriver(provider, {}, { fetch: async () => { calls++; throw new Error("no HTTP request is authorized in this fixture"); } }) });
    assert.equal(store.head().lifecycle, "awaiting_input"); assert.equal(store.head().suspensionReason, "provider_authentication"); assert.equal(store.usage("global", problem.runId).modelRequests, 0); assert.equal(store.list({ kind: "attempt" }).length, 0); assert.equal(calls, 0);
    const mock = scriptedResearchDriver([], "wrong-origin");
    assert.throws(() => resumeResearchAfterProviderFix(store, mock), /mismatch/);
    const repaired = liveDriver(provider, { MM_FIXTURE_CREDENTIAL: "fixture-not-real" }, { fetch: async () => { calls++; throw new Error("no HTTP request is authorized in this fixture"); } });
    resumeResearchAfterProviderFix(store, repaired); assert.equal(store.head().lifecycle, "running"); assert.equal(calls, 0); assert.equal(researchProviderHealth(store)!.origin, "live"); store.audit();
  } finally { store.close(); }
});
