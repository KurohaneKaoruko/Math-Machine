import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseConfig } from "../../src/runtime/config.js";
import { resolveExecutionPolicy } from "../../src/research/policy.js";
import { initializeResearchAuthorization, applyResourceGrant, auditResearchAuthorization, readAuthorization } from "../../src/research/authorization.js";
import { reserveResearch, settleResearch } from "../../src/research/budget.js";
import { ResearchStore } from "../../src/storage/research-store.js";
import type { ResourceGrant } from "../../src/domain/research.js";
import { researchHead } from "../fixtures/research.js";
import type { ExecutionPolicy } from "../../src/research/policy.js";

function fixture(live = false, override: Partial<ExecutionPolicy> = {}) {
  const provider = live ? { mode: "live", provider: "openai", model: "fixed-model", apiKeyEnv: "UNUSED_TEST_KEY", maxOutputTokens: 32, timeoutMs: 1000 } : { mode: "mock" };
  const policy = resolveExecutionPolicy(parseConfig({ schemaVersion: 1, runRoot: "runs", provider }), "research");
  policy.budget.global.modelRequests = 1; policy.budget.branch.modelRequests = 1;
  if (live) policy.budget.global.costUsd = 1;
  Object.assign(policy, override);
  const store = new ResearchStore(mkdtempSync(join(tmpdir(), "mm-research-grants-"))); store.initialize(researchHead()); initializeResearchAuthorization(store, policy);
  store.transact("scopes", {}, tx => { tx.put("branch", "b", { runId: tx.head.runId }); tx.put("epoch", "e", { runId: tx.head.runId, branchId: "b", phase: "created" }); });
  const id = reserveResearch(store, { branchId: "b", epochId: "e", kind: "model", demand: { modelRequests: 1 } }); settleResearch(store, id, null, "unknown");
  store.transact("wait", {}, tx => { tx.head.lifecycle = "awaiting_resource"; });
  const budget = structuredClone(policy.budget); budget.global.modelRequests = 3; budget.branch.modelRequests = 3;
  const grant: ResourceGrant = { schemaVersion: 1, grantId: "grant-1", runId: store.head().runId, expectedVersion: 0, budget };
  return { store, policy, grant, reservationId: id };
}
test("explicit grants extend cumulative authorization without resetting usage or base digest", () => {
  const { store, grant, reservationId } = fixture();
  try {
    const before = store.head(), result = applyResourceGrant(store, grant); assert.equal(result.duplicate, false);
    assert.equal(store.head().authorizationVersion, 1); assert.equal(store.head().configurationDigest, before.configurationDigest);
    assert.equal(store.usage("global", "run-research").modelRequests, 1); assert.equal(store.get("reservation", reservationId)!.data.status, "unknown");
    const version = store.head().stateVersion; assert.equal(applyResourceGrant(store, grant).duplicate, true); assert.equal(store.head().stateVersion, version);
    assert.throws(() => applyResourceGrant(store, { ...grant, budget: { ...grant.budget, global: { ...grant.budget!.global, modelRequests: 4 } } }), /payload conflict/);
    assert.throws(() => applyResourceGrant(store, { ...grant, grantId: "stale" }), /version conflict/);
    assert.equal(auditResearchAuthorization(store).authorizations, 2); store.audit();
    store.transact("resume", {}, tx => { tx.head.lifecycle = "running"; });
    reserveResearch(store, { branchId: "b", epochId: "e", kind: "model", demand: { modelRequests: 1 } });
    assert.equal(store.usage("branch", "b").modelRequests, 2);
  } finally { store.close(); }
});
test("finite deadlines and cumulative active time can be extended and survive reopen", () => {
  const oldDeadline = new Date(Date.now() + 60000).toISOString(), newDeadline = new Date(Date.now() + 120000).toISOString();
  const { store, grant } = fixture(false, { activeTimeLimitMs: 5000, deadline: oldDeadline }); const directory = store.directory;
  try { applyResourceGrant(store, { ...grant, activeTimeLimitMs: 10000, deadline: newDeadline }); }
  finally { store.close(); }
  const reopened = new ResearchStore(directory);
  try {
    const authorization = reopened.readView(view => readAuthorization({ head: view.head(), get: view.get }));
    assert.equal(authorization.policy.activeTimeLimitMs, 10000); assert.equal(authorization.policy.deadline, newDeadline);
    auditResearchAuthorization(reopened); reopened.audit();
  } finally { reopened.close(); }
});
test("an explicit storage grant can save its own authorization beyond the old hard capacity", () => {
  let usedBytes = 0;
  const policy = resolveExecutionPolicy(parseConfig({ schemaVersion: 1, runRoot: "runs", provider: { mode: "mock" } }), "research");
  policy.storage = { maxStorageBytes: 1024 * 1024, minFreeBytes: 0 };
  const store = new ResearchStore(mkdtempSync(join(tmpdir(), "mm-grant-capacity-")), { storage: policy.storage, capacityProbe: () => ({ usedBytes, freeBytes: 1024 * 1024 * 1024 }) });
  try {
    store.initialize(researchHead()); initializeResearchAuthorization(store, policy);
    store.transact("wait", {}, tx => { tx.head.lifecycle = "awaiting_resource"; });
    usedBytes = 1024 * 1024 - 1024; assert.throws(() => store.assertDispatchCapacity(), /capacity/);
    applyResourceGrant(store, { schemaVersion: 1, grantId: "more-space", runId: store.head().runId, expectedVersion: 0, storage: { maxStorageBytes: 2 * 1024 * 1024, minFreeBytes: 0 } });
    assert.equal(store.head().authorizationVersion, 1); store.assertDispatchCapacity(); auditResearchAuthorization(store);
  } finally { store.close(); }
});
test("grants reject privilege, scope and capacity regressions before writing", () => {
  const { store, grant, policy } = fixture();
  try {
    const before = store.head();
    for (const patch of [{ provider: { mode: "live" } }, { permissions: {} }, { allowUnboundedSpend: true }, { runId: "foreign" }, { budget: { ...grant.budget, global: { ...grant.budget!.global, modelRequests: 0 } } }, { activeTimeLimitMs: 1 }, { context: { ...policy.context, maxBytes: policy.context.maxBytes - 1 } }, { storage: { ...policy.storage, maxStorageBytes: 1 } }]) assert.throws(() => applyResourceGrant(store, { ...grant, ...patch }));
    assert.deepEqual(store.head(), before); assert.equal(auditResearchAuthorization(store).authorizations, 1);
  } finally { store.close(); }
});
test("same-model price, deadlines and capacities can be explicitly extended without changing origin", () => {
  const { store, grant, policy } = fixture(true);
  try {
    const pricing = { provider: "openai", model: "fixed-model", source: "测试价格", checkedAt: new Date(Date.now() - 1000).toISOString(), validUntil: new Date(Date.now() + 60000).toISOString(), input: 1, cacheRead: 1, cacheWrite: 1, output: 2, reasoning: 2 } as const;
    assert.throws(() => applyResourceGrant(store, { ...grant, pricing: { ...pricing, model: "different" } }), /pricing/);
    assert.throws(() => applyResourceGrant(store, { ...grant, budget: { ...grant.budget, global: { ...grant.budget!.global, costUsd: null } } }), /unlimited/);
    const amended = { ...grant, pricing, deadline: new Date(Date.now() + 120000).toISOString(), context: { ...policy.context, maxBytes: policy.context.maxBytes * 2 } };
    // 原始累计 deadline 为 null（不限期），不能把它缩短成一个新期限。
    assert.throws(() => applyResourceGrant(store, amended), /deadline/);
    applyResourceGrant(store, { ...amended, deadline: null });
    const result = store.readView(view => readAuthorization({ head: view.head(), get: view.get }));
    assert.equal(result.policy.pricing!.model, "fixed-model"); assert.equal(result.policy.context.maxBytes, policy.context.maxBytes * 2);
    assert.deepEqual(result.policy.provider, policy.provider); assert.equal(result.policy.allowUnboundedSpend, false);
  } finally { store.close(); }
});
test("new grants cannot revive terminal or active runs", () => {
  for (const lifecycle of ["completed", "cancelled", "running", "failed"] as const) {
    const { store, grant } = fixture();
    try { store.transact("state", {}, tx => { tx.head.lifecycle = lifecycle; }); assert.throws(() => applyResourceGrant(store, grant), /inactive resumable/); }
    finally { store.close(); }
  }
});
