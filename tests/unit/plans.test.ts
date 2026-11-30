import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { RunStore } from "../../src/storage/store.js";
import { createProblem } from "../../src/domain/problems.js";
import { makeTask } from "../../src/workflow/tasks.js";
import { submitPlan, taskReady } from "../../src/workflow/plans.js";
import { equation } from "../fixtures/problems.js";
test("versioned plans reject cycles, permissions, stale input and old-version dependencies atomically", () => {
  const store = new RunStore(mkdtempSync(join(tmpdir(), "mm-plan-")));
  const problem = createProblem(equation, "r"), branch = { id: "b", runId: "r", problemId: problem.id, assumptions: [], validityStatus: "current", coverage: "pending" };
  const state: any = { runId: "r", problems: [problem], branches: [branch], tasks: [], claims: [], evidence: [], attempts: [], plans: [], actions: [] };
  const planner = makeTask(state, "orchestrator", branch, "planner", "initial"); planner.executionStatus = "succeeded"; state.tasks.push(planner); store.initialize(state);
  const node: any = { key: "a", role: "solver", goal: "求解", dependsOn: [], inputEvidenceIds: [], allowedTools: ["math_calculate"], expectedOutput: "候选" };
  for (const bad of [
    { reason: "循环", nodes: [{ ...node, dependsOn: ["b"] }, { ...node, key: "b", dependsOn: ["a"] }] },
    { reason: "越权", nodes: [{ ...node, allowedTools: ["shell"] }] },
    { reason: "旧输入", inputVersion: 2, nodes: [node] },
    { reason: "旧依赖", nodes: [{ ...node, dependsOn: ["old-task-id"] }] },
  ]) {
    const before = store.snapshot().stateVersion; assert.throws(() => submitPlan(store, planner, bad));
    assert.equal(store.snapshot().stateVersion, before); assert.equal(store.snapshot().tasks.length, 1);
  }
  const first = submitPlan(store, planner, { reason: "v1", nodes: [node] });
  const old = store.snapshot().tasks[1]; assert.equal(taskReady(store.snapshot(), old), true);
  const second = submitPlan(store, planner, { reason: "v2", parentPlanId: first.id, nodes: [node] });
  const snapshot = store.snapshot(); assert.equal(snapshot.plans[1].parentId, first.id); assert.equal(snapshot.plans[1].version, 2);
  assert.notEqual(snapshot.tasks[2].id, old.id); assert.equal(taskReady(snapshot, old), false); assert.equal(taskReady(snapshot, snapshot.tasks[2]), true);
  assert.equal(submitPlan(store, planner, { reason: "v2", parentPlanId: first.id, nodes: [node] }).id, second.id); store.verify(); store.close();
});
