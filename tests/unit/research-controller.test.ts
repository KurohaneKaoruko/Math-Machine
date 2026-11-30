import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createProblem } from "../../src/domain/problems.js";
import { parseRecord } from "../../src/domain/schemas.js";
import { parseConfig } from "../../src/runtime/config.js";
import { initializeResearchAuthorization } from "../../src/research/authorization.js";
import { proposeResearchRoute } from "../../src/research/agenda.js";
import { advanceResearchController, beginResearchEpoch, checkpointResearchEpoch, closeResearchEpoch, openResearchEpoch, runResearchController, ResearchControllerBusyError } from "../../src/research/controller.js";
import { resolveExecutionPolicy } from "../../src/research/policy.js";
import { makeResearchTask, bindResearchTask } from "../../src/research/task-identity.js";
import { ResearchStore } from "../../src/storage/research-store.js";
import { researchHead } from "../fixtures/research.js";
import { equation } from "../fixtures/problems.js";

function fixture() {
  const problem = createProblem(equation, "run-controller"), branch = parseRecord("Branch", { schemaVersion: 1, id: "b", runId: problem.runId, problemId: problem.id, version: 1, assumptions: [], coverage: "pending", validityStatus: "current" });
  const store = new ResearchStore(mkdtempSync(join(tmpdir(), "mm-research-controller-"))), head = researchHead(problem.runId); head.rootProblemId = problem.id;
  store.initialize(head, [{ kind: "problem", id: problem.id, data: problem }, { kind: "branch", id: "b", data: branch }]);
  initializeResearchAuthorization(store, resolveExecutionPolicy(parseConfig({ schemaVersion: 1, runRoot: "runs", provider: { mode: "mock" } }), "research"));
  const route = proposeResearchRoute(store, { problemId: problem.id, branchId: "b", goal: "完整原目标", method: "direct", parameters: {}, assumptions: [], dependsOn: [], reason: "独立控制器测试", obligation: problem.goal.obligations[0], sourceRefs: [] }).result.route;
  return { store, problem, branch, route };
}
test("epoch selection/opening, execution checkpoint and closing are idempotent under one immutable problem identity", () => {
  const { store, problem, route } = fixture();
  try {
    const original = store.get("problem", problem.id), epoch = openResearchEpoch(store, 1000)!;
    assert.equal(epoch.number, 1); assert.equal(epoch.routeId, route.id); assert.equal(store.head().selectionOrdinal, 1);
    let version = store.head().stateVersion; assert.deepEqual(openResearchEpoch(store, 2000), epoch); assert.equal(store.head().stateVersion, version);
    assert.throws(() => closeResearchEpoch(store, epoch.id, 2000), /cursor/);
    beginResearchEpoch(store, epoch.id); checkpointResearchEpoch(store, epoch.id); const closed = closeResearchEpoch(store, epoch.id, 3000);
    version = store.head().stateVersion; assert.deepEqual(closeResearchEpoch(store, epoch.id, 4000), closed); assert.equal(store.head().stateVersion, version); assert.equal(closed.activeMs, 2000);
    const second = openResearchEpoch(store, 5000)!; assert.equal(second.number, 2); assert.notEqual(second.id, epoch.id); assert.equal(store.head().selectionOrdinal, 2);
    assert.equal(store.head().lifecycle, "running"); assert.equal(store.head().mathematicalOutcome, "unresolved"); assert.equal(store.head().terminationReason, null); assert.deepEqual(store.get("problem", problem.id), original); store.audit();
  } finally { store.close(); }
});
test("reentry after a partial execution commit reuses the epoch and deterministic tasks, and after checkpoint does not execute again", async () => {
  const { store, problem, branch } = fixture(); const directory = store.directory; let calls = 0;
  const execute = (target: ResearchStore) => async (epoch: NonNullable<ReturnType<typeof openResearchEpoch>>) => {
    calls++; const identity = { epochId: epoch.id, routeId: epoch.routeId, planRevision: `plan-${epoch.id}`, nodeKey: "solver" }, task = makeResearchTask(problem.runId, problem, "solver", branch, identity);
    if (!target.get("task", task.id)) target.transact("partial_task_fixture", {}, tx => { tx.put("task", task.id, task, 0); bindResearchTask(tx, task, identity); });
    if (calls === 1) throw new Error("interrupted after committed task identity");
  };
  try { await assert.rejects(advanceResearchController(store, { executeEpoch: execute(store), now: () => 1000 }), /interrupted/); assert.equal(store.head().epochNumber, 1); assert.equal(store.head().counts.tasks, 1); } finally { store.close(); }
  const reopened = new ResearchStore(directory);
  try {
    await advanceResearchController(reopened, { executeEpoch: execute(reopened), now: () => 2000 }); assert.equal(reopened.head().epochNumber, 1); assert.equal(reopened.head().counts.tasks, 1); assert.equal(calls, 2);
    const second = openResearchEpoch(reopened, 3000)!; beginResearchEpoch(reopened, second.id); checkpointResearchEpoch(reopened, second.id);
    await advanceResearchController(reopened, { executeEpoch: async () => { throw new Error("checkpoint must not execute twice"); }, now: () => 4000 }); assert.equal(reopened.get("epoch", second.id)!.data.phase, "completed"); reopened.audit();
  } finally { reopened.close(); }
});
test("the controller chains finite epochs without an implicit count cap, stops on persisted control and prevents concurrent advancement", async () => {
  const { store } = fixture(); let executions = 0;
  try {
    const result = await runResearchController(store, { now: () => 1000 + executions * 1000, executeEpoch: async () => { executions++; await assert.rejects(advanceResearchController(store, { executeEpoch: async () => {} }), ResearchControllerBusyError); }, afterEpoch: epoch => { if (epoch.number === 4) store.transact("pause_fixture", {}, tx => { tx.head.lifecycle = "paused"; }); } });
    assert.equal(executions, 4); assert.equal(result.reason, "inactive"); assert.equal(store.head().epochNumber, 4); assert.equal(store.head().mathematicalOutcome, "unresolved");
    const version = store.head().stateVersion; assert.equal(openResearchEpoch(store), null); assert.equal(store.head().stateVersion, version); store.audit();
  } finally { store.close(); }
});
