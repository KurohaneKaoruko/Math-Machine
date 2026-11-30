import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { scriptedDriver } from "../../src/agents/runner.js";
import { projectContext } from "../../src/agents/roles.js";
import { createProblem } from "../../src/domain/problems.js";
import { parseRecord, type Role } from "../../src/domain/schemas.js";
import { parseConfig } from "../../src/runtime/config.js";
import { ResearchStore } from "../../src/storage/research-store.js";
import { domainMetadataId } from "../../src/storage/domain-keys.js";
import { initializeResearchAuthorization } from "../../src/research/authorization.js";
import { proposeResearchRoute } from "../../src/research/agenda.js";
import { buildResearchContext, contextBytes, ResearchContextCapacityError, researchContextByteLimit } from "../../src/research/context.js";
import { executeResearchTask } from "../../src/research/execution.js";
import { resolveExecutionPolicy } from "../../src/research/policy.js";
import { bindResearchTask, makeResearchTask } from "../../src/research/task-identity.js";
import { publicReference } from "../../src/research/references.js";
import { submitCandidate } from "../../src/verification/claims.js";
import { equation } from "../fixtures/problems.js";
import { researchHead } from "../fixtures/research.js";

function fixture(maxBytes = 65536, maxRecords = 128) {
  const problem = createProblem({ ...equation, assumptions: ["完整保留的原条件：不得删除量词、原域或排除情形。"] }, "run-context"), branch = parseRecord("Branch", { schemaVersion: 1, id: "b", runId: problem.runId, problemId: problem.id, version: 1, assumptions: problem.assumptions, coverage: "pending", validityStatus: "current" });
  const store = new ResearchStore(mkdtempSync(join(tmpdir(), "mm-research-context-"))), head = researchHead(problem.runId); head.rootProblemId = problem.id; head.currentEpochId = "e1"; head.lifecycle = "running";
  store.initialize(head, [{ kind: "problem", id: problem.id, data: problem }, { kind: "branch", id: branch.id, data: branch }]);
  initializeResearchAuthorization(store, resolveExecutionPolicy(parseConfig({ schemaVersion: 1, runRoot: "runs", provider: { mode: "mock" }, execution: { context: { maxBytes, maxRecords } } }), "research"));
  const route = proposeResearchRoute(store, { problemId: problem.id, branchId: branch.id, goal: "原目标", method: "direct", parameters: {}, assumptions: branch.assumptions, dependsOn: [], reason: "保留原条件", obligation: problem.goal.obligations[0], sourceRefs: [] }).result.route;
  store.transact("epoch_fixture", {}, tx => tx.put("epoch", "e1", { id: "e1", runId: problem.runId, problemId: problem.id, branchId: branch.id, routeId: route.id, number: 1, phase: "created" }));
  const make = (role: Role) => {
    const identity = { epochId: "e1", routeId: route.id, planRevision: `plan-${role}`, nodeKey: role }, task = makeResearchTask(problem.runId, problem, role, branch, identity);
    store.transact("task_fixture", {}, tx => { tx.put("task", task.id, task, 0); bindResearchTask(tx, task, identity); }); return task;
  };
  return { store, problem, branch, route, make };
}
test("Verifier projection contains complete immutable semantics and its required candidate, not the Solver history or unrelated same-branch claims", () => {
  const { store, problem, branch, make } = fixture();
  try {
    const solver = make("solver"), verifier = make("verifier"), claim = submitCandidate(store, solver, { statement: "公开的目标候选", derivation: ["公开且不删条件的推导"], conditions: branch.assumptions, scope: "original_goal", kind: "candidate", evidenceIds: [], dependsOn: [], values: [{ kind: "integer", value: "1" }] });
    store.transact("target_fixture", {}, tx => tx.put("scope_status", domainMetadataId("taskTargets", verifier.id), { value: claim.id }));
    let start = store.metrics.rowsRead; const before = buildResearchContext(store, verifier), reads = store.metrics.rowsRead - start;
    for (let i = 0; i < 1000; i += 40) store.transact("unrelated_history_fixture", {}, tx => { for (let j = i; j < i + 40; j++) tx.put("claim", `old-${j}`, { runId: problem.runId, problemId: problem.id, branchId: branch.id, statement: "不相关的历史草稿，不应进入当前审查输入", unused: "history".repeat(100) }, 0); });
    start = store.metrics.rowsRead; const after = buildResearchContext(store, verifier); assert.equal(store.metrics.rowsRead - start, reads);
    assert.deepEqual(after, before); assert.deepEqual(after.problem, problem); assert.deepEqual(after.research!.originalProblem, problem); assert.deepEqual(after.branch.assumptions, branch.assumptions); assert.deepEqual(after.problem.goal.obligations, problem.goal.obligations);
    assert.deepEqual(after.claims.map(value => value.id), [claim.id]); assert.ok(!JSON.stringify(projectContext(after)).includes("不相关的历史草稿")); assert.ok(contextBytes(after) <= 65536); store.audit();
  } finally { store.close(); }
});
test("minimum semantic or record capacity fails before driver creation without truncating conditions or spending a request", async () => {
  for (const [maxBytes, maxRecords] of [[1024, 128], [65536, 2]]) {
    const { store, make } = fixture(maxBytes, maxRecords); const task = make("solver"); let drivers = 0;
    try {
      assert.throws(() => buildResearchContext(store, task), error => error instanceof ResearchContextCapacityError && error.minimal);
      await assert.rejects(executeResearchTask(store, task, { driverFactory: () => { drivers++; return scriptedDriver([], "must-not-create"); } }, () => {}), ResearchContextCapacityError);
      assert.equal(drivers, 0); assert.equal(store.list({ kind: "attempt" }).length, 0); store.audit();
    } finally { store.close(); }
  }
});
test("optional oversized notes are omitted before necessary content and the model input envelope tightens configured bytes", () => {
  const { store, problem, route, make } = fixture();
  try {
    const task = make("verifier"), ref = store.readView(view => publicReference({ head: view.head(), get: view.get }, "problem", problem.id));
    store.transact("large_note_fixture", {}, tx => tx.put("note", "huge-note", { schemaVersion: 1, id: "huge-note", runId: problem.runId, problemId: problem.id, branchId: "b", routeId: route.id, epochId: "e1", authorTaskId: task.id, category: "failure", summary: "可选历史".repeat(20000), scope: "索引", sourceRefs: [ref], validityGeneration: 0, createdAt: new Date(0).toISOString() }));
    const driver = scriptedDriver([], "context-window"); driver.model = { ...driver.model, contextWindow: 131072 };
    const context = buildResearchContext(store, task, { driver });
    assert.deepEqual(context.problem, problem); assert.equal(context.research!.notes.length, 0); assert.ok(contextBytes(context) <= researchContextByteLimit(65536, driver));
    driver.model = { ...driver.model, contextWindow: 17000 }; assert.throws(() => buildResearchContext(store, task, { driver }), ResearchContextCapacityError); store.audit();
  } finally { store.close(); }
});
