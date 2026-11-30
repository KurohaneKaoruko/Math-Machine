import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createProblem } from "../../src/domain/problems.js";
import { parseRecord, type Task } from "../../src/domain/schemas.js";
import { RunStore } from "../../src/storage/store.js";
import { ResearchStore } from "../../src/storage/research-store.js";
import { domainTransaction, type DomainStore } from "../../src/storage/domain-repository.js";
import { makeTask } from "../../src/workflow/tasks.js";
import { submitPlan } from "../../src/workflow/plans.js";
import { submitCandidate, submitReview } from "../../src/verification/claims.js";
import { researchHead } from "../fixtures/research.js";
import { equation } from "../fixtures/problems.js";

function fixture(format: 1 | 2) {
  const problem = createProblem(equation, "run-contract"), branch = parseRecord("Branch", { schemaVersion: 1, id: "branch-1", runId: problem.runId, problemId: problem.id, version: 1, assumptions: [], validityStatus: "current", coverage: "pending" });
  const state: any = { runId: problem.runId, problems: [problem], branches: [branch], tasks: [], plans: [], claims: [], reviews: [], evidence: [], attempts: [], actions: [] };
  const planner = makeTask(state, "orchestrator", branch, "planner", "initial"); planner.executionStatus = "succeeded"; state.tasks.push(planner);
  const directory = mkdtempSync(join(tmpdir(), "mm-domain-repo-")); let store: DomainStore;
  if (format === 1) { store = new RunStore(directory); store.initialize(state); }
  else {
    store = new ResearchStore(directory); const head = researchHead(problem.runId); head.rootProblemId = problem.id;
    store.initialize(head, [{ kind: "problem", id: problem.id, data: problem }, { kind: "branch", id: branch.id, data: branch }, { kind: "task", id: planner.id, data: planner }]);
  }
  const get = (kind: "task" | "plan" | "claim" | "review", id: string) => store instanceof ResearchStore ? store.get(kind, id)!.data : store.snapshot()[`${kind}s`].find((record: any) => record.id === id);
  const version = () => store instanceof ResearchStore ? store.head().stateVersion : store.snapshot().stateVersion;
  return { store, problem, branch, planner, get, version };
}
const node = { key: "solve", role: "solver" as const, goal: "求全部解", dependsOn: [], inputEvidenceIds: [], allowedTools: ["math_calculate"], expectedOutput: "公开候选" };
const candidate = { statement: "候选根", derivation: ["待独立检查"], conditions: [], scope: "original_goal" as const, kind: "candidate" as const, evidenceIds: [], dependsOn: [], values: [{ kind: "integer" as const, value: "1" }] };
for (const format of [1, 2] as const) {
  test(`schema ${format}: plans, candidates and independent reviews use the same atomic scoped contract`, () => {
    const { store, planner, problem, branch, get, version } = fixture(format);
    try {
      for (const payload of [{ reason: "越权", nodes: [{ ...node, allowedTools: ["shell"] }] }, { reason: "循环", nodes: [{ ...node, dependsOn: ["solve"] }] }, { reason: "旧输入", inputVersion: 99, nodes: [node] }]) {
        const before = version(); assert.throws(() => submitPlan(store, planner, payload)); assert.equal(version(), before);
      }
      const plan = submitPlan(store, planner, { reason: "初始路线", nodes: [node] }), task = get("task", get("plan", plan.id).taskIds[0]) as Task;
      assert.equal(submitPlan(store, planner, { reason: "初始路线", nodes: [node] }).id, plan.id);
      const first = submitCandidate(store, task, candidate); assert.equal(submitCandidate(store, task, candidate).id, first.id);
      assert.equal(get("claim", first.id).verificationMethod, "none"); assert.equal(get("claim", first.id).reviewStatus, "pending");
      assert.throws(() => submitCandidate(store, task, { ...candidate, conditions: ["额外假设"] }), /conditions/);
      const reviewer = makeTask({ runId: problem.runId, problems: [problem] }, "verifier", branch, "review", plan.id, [task.id]);
      domainTransaction(store, "review_task", {}, repo => { repo.put("task", reviewer.id, reviewer, null); repo.link("task", reviewer.id, "task", task.id); });
      const review = { claimId: first.id, verdict: "inconclusive" as const, checkedObligations: [], gaps: ["缺完整性证书"], suggestions: ["检查遗漏根"], counterexampleEvidenceIds: [] };
      const submitted = submitReview(store, reviewer, review); assert.equal(submitReview(store, reviewer, review).id, submitted.id);
      assert.deepEqual(get("claim", first.id).reviewIds, [submitted.id]);
      const revised = submitCandidate(store, task, { ...candidate, revisionOf: first.id, statement: "修订候选" });
      assert.equal(get("claim", first.id).validityStatus, "stale"); assert.equal(get("claim", revised.id).parentId, first.id);
      assert.equal(get("review", submitted.id).claimId, first.id);
      assert.throws(() => submitReview(store, { ...reviewer, inputDigest: "wrong" }, review), /stale/i);
      if (store instanceof ResearchStore) store.audit(); else store.verify();
    } finally { store.close(); }
  });
  test(`schema ${format}: expected-version conflicts roll back the whole domain unit of work`, () => {
    const { store, planner, version } = fixture(format);
    try {
      const before = version();
      assert.throws(() => domainTransaction(store, "stale_write", {}, repo => {
        const task = repo.get("task", planner.id)!;
        repo.put("task", planner.id, { ...task.data, goal: "不能保存" }, "forged-version");
      }), /version conflict/);
      assert.equal(version(), before);
    } finally { store.close(); }
  });
}
test("indexed submissions preserve unselected historical records and read a bounded dependency set", () => {
  const { store, planner } = fixture(2); assert.ok(store instanceof ResearchStore);
  try {
    for (let i = 0; i < 500; i++) store.transact("historical", {}, tx => tx.put("note", `history-${i}`, { text: "保留审计", i }));
    const oldest = store.get("note", "history-0"), reads = store.metrics.rowsRead;
    submitPlan(store, planner, { reason: "有界工作集", nodes: [node] });
    assert.ok(store.metrics.rowsRead - reads < 100, `reads=${store.metrics.rowsRead - reads}`);
    assert.deepEqual(store.get("note", "history-0"), oldest); assert.equal(store.list({ kind: "note", limit: 128 }).length, 128);
    store.audit();
  } finally { store.close(); }
});
