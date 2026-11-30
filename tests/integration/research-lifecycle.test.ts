import assert from "node:assert/strict";
import test from "node:test";
import { runResearchEngine } from "../../src/research/epoch.js";
import { assertResearchLifecycle, requestResearchControl, finishResearchControl, suspendResearch } from "../../src/research/lifecycle.js";
import { researchEngineDriver, researchEngineFixture } from "../fixtures/research-engine.js";
import { equation } from "../fixtures/problems.js";

test("cumulative authorization exhaustion is a resumable resource suspension across local epoch refresh, never completion", async () => {
  const limits = { planningRounds: null, modelRequests: null, toolExecutions: null, tokens: null, timeMs: null, costUsd: null };
  const { store, problem } = researchEngineFixture({ epoch: { modelRequests: 2 } }, equation, { budget: { global: { ...limits, modelRequests: 3 }, branch: limits } });
  try {
    await runResearchEngine(store, { driverFactory: researchEngineDriver(store) });
    const head = store.head(); assertResearchLifecycle(head); assert.equal(head.lifecycle, "awaiting_resource"); assert.equal(head.mathematicalOutcome, "unresolved"); assert.equal(head.suspensionReason, "global_modelRequests_exhausted"); assert.equal(head.terminationReason, null); assert.equal(head.epochNumber, 2);
    assert.equal(store.usage("global", problem.runId).modelRequests, 3); const version = head.stateVersion;
    await runResearchEngine(store, { driverFactory: () => { throw new Error("suspended research does not dispatch without explicit resume"); } }); assert.equal(store.head().stateVersion, version); store.audit();
  } finally { store.close(); }
});
test("an absolute deadline or necessary context overflow returns honest resource waiting with zero model dispatch", async () => {
  for (const deadline of [true, false]) {
    const { store, problem } = researchEngineFixture(deadline ? {} : { context: { maxBytes: 1024 } }, equation, deadline ? { deadline: new Date(Date.now() - 1000).toISOString() } : {}); let created = 0;
    try {
      await runResearchEngine(store, { driverFactory: () => { created++; throw new Error("must not create a driver before necessary context fits"); } });
      assertResearchLifecycle(store.head()); assert.equal(store.head().lifecycle, "awaiting_resource"); assert.equal(store.head().terminationReason, null); assert.equal(store.head().mathematicalOutcome, "unresolved"); assert.equal(created, 0); assert.equal(store.usage("global", problem.runId).modelRequests, 0); store.audit();
    } finally { store.close(); }
  }
});
test("unexpected engineering failure records an unsafe-continuation boundary, never a mathematical refutation or success", async () => {
  const { store } = researchEngineFixture();
  try {
    await runResearchEngine(store, { driverFactory: () => { throw new Error("injected internal fixture fault"); } });
    assertResearchLifecycle(store.head()); assert.equal(store.head().lifecycle, "failed"); assert.equal(store.head().mathematicalOutcome, "unresolved"); assert.equal(store.head().terminationReason, "unsafe_continuation"); assert.equal(store.head().suspensionReason, null);
    assert.match(store.list({ kind: "blocker" })[0]!.data.requiredAction, /最后可靠提交/); const version = store.head().stateVersion;
    requestResearchControl(store, "pause"); requestResearchControl(store, "cancel"); await runResearchEngine(store, { driverFactory: researchEngineDriver(store) }); assert.equal(store.head().stateVersion, version); store.audit();
  } finally { store.close(); }
});
test("pause and cancel commit before driver dispatch, retain consumption, and repeated controls never reactivate terminal work", async () => {
  for (const action of ["pause", "cancel"] as const) {
    const { store, problem } = researchEngineFixture();
    try {
      await runResearchEngine(store, { driverFactory: (task, context) => { requestResearchControl(store, action); return researchEngineDriver(store)(task, context); } });
      assertResearchLifecycle(store.head()); assert.equal(store.head().lifecycle, action === "pause" ? "paused" : "cancelled"); assert.equal(store.head().mathematicalOutcome, "unresolved"); assert.equal(store.head().terminationReason, action === "cancel" ? "user_cancelled" : null);
      assert.equal(store.usage("global", problem.runId).planningRounds, 1); assert.equal(store.usage("global", problem.runId).modelRequests, 0); const version = store.head().stateVersion;
      requestResearchControl(store, action); finishResearchControl(store); await runResearchEngine(store, { driverFactory: () => { throw new Error("inactive control must not dispatch"); } }); assert.equal(store.head().stateVersion, version); store.audit();
    } finally { store.close(); }
  }
});
test("partial mathematical coverage survives a resource wait, but only complete original coverage sets terminal success", async () => {
  const { store } = researchEngineFixture({}, { ...equation, variables: { x: { kind: "unspecified" } } });
  try {
    await runResearchEngine(store, { driverFactory: researchEngineDriver(store, 1, false), afterEpoch: () => { suspendResearch(store, { kind: "resource", reason: "explicit_fixture_resource_wait", requiredAction: "显式补充资源", affectedIds: [], sourceRefs: [] }); } });
    assertResearchLifecycle(store.head()); assert.equal(store.head().lifecycle, "awaiting_resource"); assert.equal(store.head().mathematicalOutcome, "partial"); assert.equal(store.head().terminationReason, null); assert.equal(store.head().epochNumber, 1); store.audit();
  } finally { store.close(); }
  const complete = researchEngineFixture();
  try {
    await runResearchEngine(complete.store, { driverFactory: researchEngineDriver(complete.store, 1) }); assertResearchLifecycle(complete.store.head()); assert.equal(complete.store.head().lifecycle, "completed"); assert.equal(complete.store.head().mathematicalOutcome, "established");
    const version = complete.store.head().stateVersion; requestResearchControl(complete.store, "cancel"); requestResearchControl(complete.store, "pause"); finishResearchControl(complete.store); await runResearchEngine(complete.store, { driverFactory: () => { throw new Error("completed research never dispatches"); } }); assert.equal(complete.store.head().stateVersion, version); complete.store.audit();
  } finally { complete.store.close(); }
});
