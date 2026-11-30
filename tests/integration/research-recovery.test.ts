import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { ResearchStore } from "../../src/storage/research-store.js";
import { RunLock } from "../../src/storage/lock.js";
import { RunControl } from "../../src/runtime/control.js";
import { runResearchEngine } from "../../src/research/epoch.js";
import { validateResearchRecovery, withRecoveredResearch, activateRecoveredResearch } from "../../src/research/recovery.js";
import { researchEngineDriver, researchEngineFixture } from "../fixtures/research-engine.js";
import { solve, demoDriverFactory } from "../../src/api/index.js";
import { equation } from "../fixtures/problems.js";
import { invalidateResearchRecord, processResearchInvalidation, researchValidity } from "../../src/research/validity.js";
import { readResearchNotes } from "../../src/research/notes.js";
import { openResearchEpoch, beginResearchEpoch } from "../../src/research/controller.js";
import { bindResearchTask, makeResearchTask } from "../../src/research/task-identity.js";
import { reserveResearch } from "../../src/research/budget.js";
import { parseRecord } from "../../src/domain/schemas.js";
import { domainMetadataId } from "../../src/storage/domain-keys.js";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";

const commits = (directory: string) => { const db = new DatabaseSync(join(directory, "run.sqlite"), { readOnly: true }); try { return (db.prepare("SELECT COUNT(*) AS count FROM commits").get() as { count: number }).count; } finally { db.close(); } };
test("explicit recovery audits the sealed schema 2 run under the sole lock and continues a paused partial epoch with new task/session identities", async () => {
  const { store, problem } = researchEngineFixture(); const directory = store.directory, control = new RunControl(); let prior: string, consumption: number;
  try {
    await runResearchEngine(store, { control, driverFactory: (task, context) => { const driver = researchEngineDriver(store)(task, context); driver.streamFn = () => { setImmediate(() => control.request("pause")); return createAssistantMessageEventStream(); }; return driver; } });
    assert.equal(store.head().lifecycle, "paused"); prior = store.list({ kind: "task" })[0]!.id; consumption = store.usage("global", problem.runId).modelRequests;
    validateResearchRecovery(store);
  } finally { store.close(); }
  const result = await withRecoveredResearch(directory, async recovered => {
    activateRecoveredResearch(recovered); await runResearchEngine(recovered, { driverFactory: researchEngineDriver(recovered, 1) });
    assert.equal(recovered.get("task", prior!)!.data.executionStatus, "failed"); assert.ok(recovered.list({ kind: "task", limit: 50 }).some(record => record.id !== prior && record.data.role === "orchestrator"));
    assert.equal(recovered.usage("global", problem.runId).modelRequests, consumption! + 8); recovered.audit(); return recovered.head();
  });
  assert.equal(result.lifecycle, "completed"); assert.equal(result.epochNumber, 1); assert.equal(result.rootProblemId, problem.id);
});
test("synthetic interrupted intent reconciliation retains the original reservation exactly once and never treats unknown remote usage as free", async () => {
  const provider = { mode: "live" as const, provider: "openai" as const, model: openaiProvider().getModels().find(model => model.api === "openai-responses")!.id, apiKeyEnv: "MM_FIXTURE_KEY", maxOutputTokens: 32, timeoutMs: 1000 };
  const { store, problem, branch, route } = researchEngineFixture({ allowUnboundedSpend: true }, undefined, { provider }); const directory = store.directory, epoch = openResearchEpoch(store)!; beginResearchEpoch(store, epoch.id);
  const identity = { epochId: epoch.id, routeId: route.id, planRevision: "interrupted-plan", nodeKey: "solver" }, task = makeResearchTask(problem.runId, problem, "solver", branch, identity), attemptId = "interrupted-model-attempt";
  store.transact("interrupted_task_fixture", {}, tx => { tx.put("task", task.id, { ...task, executionStatus: "running" }, 0); bindResearchTask(tx, task, identity); });
  const reservationId = reserveResearch(store, { branchId: branch.id, epochId: epoch.id, kind: "model", demand: { modelRequests: 1, tokens: 4096, costUsd: 0.25 } }, (tx, reservationId) => {
    tx.put("attempt", attemptId, parseRecord("ExecutionAttempt", { schemaVersion: 1, id: attemptId, runId: problem.runId, problemId: problem.id, branchId: branch.id, taskId: task.id, kind: "model", origin: "live", key: "f".repeat(64), executionStatus: "running", replay: "never", parameters: { provider: provider.provider, model: provider.model }, startedAt: new Date().toISOString(), usageKnown: false, costUsd: null, reservedCostUsd: 0.25 }), 0);
    tx.put("task", task.id, { ...tx.get("task", task.id)!.data, attemptIds: [attemptId] });
    tx.put("scope_status", domainMetadataId("attemptReservation", attemptId), { runId: problem.runId, attemptId, reservationId, epochId: epoch.id }, 0);
  });
  const consumed = store.usage("global", problem.runId); store.close();
  for (let pass = 0; pass < 2; pass++) await withRecoveredResearch(directory, async recovered => {
    assert.equal(recovered.get("attempt", attemptId)!.data.executionStatus, "unknown"); const reservation = recovered.get("reservation", reservationId)!.data;
    assert.equal(reservation.status, "unknown"); assert.equal(reservation.charged.tokens, 4096); assert.equal(reservation.charged.costUsd, 0.25); assert.equal(recovered.get("task", task.id)!.data.executionStatus, "failed");
    assert.deepEqual(recovered.usage("global", problem.runId), consumed); assert.equal(recovered.get("reservation", reservationId)!.revision, 2); recovered.audit();
  });
});
test("recovery validates note historical sources and actual artifacts; a withdrawn summary remains unavailable rather than being revived", async () => {
  const { store } = researchEngineFixture(); const control = new RunControl();
  try {
    await runResearchEngine(store, { control, driverFactory: researchEngineDriver(store), afterEpoch: () => { control.request("pause"); } });
    const claim = store.list({ kind: "claim" })[0]!.data; invalidateResearchRecord(store, "claim", claim.id, "恢复时保留已撤回来源", { withdrawn: true });
    while (store.readView(view => researchValidity({ head: view.head(), get: view.get }).pendingJobs)) processResearchInvalidation(store);
    const audit = validateResearchRecovery(store); assert.equal(audit.notes, 1); assert.equal(audit.staleNotes, 1); assert.ok(store.list({ kind: "artifact" }).length > 0);
    const visible = readResearchNotes(store, { runId: claim.runId, problemId: claim.problemId, branchId: claim.branchId }); assert.equal(visible[0]!.current, false);
    const artifact = store.list({ kind: "artifact" })[0]!.data; writeFileSync(join(store.directory, artifact.path), "damaged evidence"); const count = commits(store.directory);
    await assert.rejects(withRecoveredResearch(store.directory, async () => { throw new Error("must not enter after corrupt artifact"); }), /digest|artifact|size/i); assert.equal(commits(store.directory), count);
  } finally { store.close(); }
});
for (const damage of ["configuration", "epoch", "authorization", "note", "index"]) test(`recovery rejects ${damage} corruption before reconciliation or new external work`, async () => {
  const { store } = researchEngineFixture(); const control = new RunControl(); let entered = false;
  try {
    await runResearchEngine(store, { control, driverFactory: researchEngineDriver(store), afterEpoch: () => { control.request("pause"); } });
    if (damage === "configuration") store.db.exec("UPDATE records SET data=json_set(data,'$.config.seed',999) WHERE kind='configuration'");
    else if (damage === "index") store.db.exec("UPDATE records SET status='wrong' WHERE kind='epoch'");
    else store.db.prepare("UPDATE records SET data=json_set(data,'$.corrupt',1) WHERE kind=?").run(damage);
    const count = commits(store.directory);
    await assert.rejects(withRecoveredResearch(store.directory, async () => { entered = true; }), /integrity|configuration|immutable|schema|record/i);
    assert.equal(entered, false); assert.equal(commits(store.directory), count);
  } finally { store.close(); }
});
test("an active writer, incompatible schema 1, and completed/cancelled/unsafe terminal runs never acquire a dangerous recovery execution", async () => {
  const { store } = researchEngineFixture(), lock = new RunLock(store.directory);
  try { await assert.rejects(withRecoveredResearch(store.directory, async () => {}), /active writer/); } finally { lock.release(); store.close(); }
  const directory = mkdtempSync(join(tmpdir(), "mm-research-legacy-recovery-"));
  await solve({ directory, problem: { ...equation, variables: { x: { kind: "unspecified" } } }, driverFactory: demoDriverFactory });
  const before = readFileSync(join(directory, "run.sqlite")); await assert.rejects(withRecoveredResearch(directory, async () => {}), /incompatible.*schema|no implicit migration/i); assert.deepEqual(readFileSync(join(directory, "run.sqlite")), before);
  for (const terminal of ["completed", "cancelled", "failed"]) {
    const fixture = researchEngineFixture(), control = new RunControl();
    try {
      await runResearchEngine(fixture.store, { control, driverFactory: terminal === "failed" ? () => { throw new Error("unsafe fixture"); } : (task, context) => { if (terminal === "cancelled") control.request("cancel"); return researchEngineDriver(fixture.store, 1)(task, context); } });
      assert.equal(fixture.store.head().lifecycle, terminal); const count = commits(fixture.store.directory);
      await assert.rejects(withRecoveredResearch(fixture.store.directory, async () => { throw new Error("must not execute terminal work"); }), /terminal|unsafe/i); assert.equal(commits(fixture.store.directory), count);
    } finally { fixture.store.close(); }
  }
});
