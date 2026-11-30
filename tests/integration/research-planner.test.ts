import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { createProblem } from "../../src/domain/problems.js";
import { parseRecord, type Task } from "../../src/domain/schemas.js";
import { parseConfig } from "../../src/runtime/config.js";
import { ResearchStore } from "../../src/storage/research-store.js";
import { initializeResearchAuthorization } from "../../src/research/authorization.js";
import { proposeResearchRoute } from "../../src/research/agenda.js";
import { executeResearchTask } from "../../src/research/execution.js";
import { ResearchPlanSubmissionSchema, submitResearchPlan, type ResearchPlanSubmission } from "../../src/research/planner.js";
import { recordResearchProgress } from "../../src/research/progress.js";
import { resolveExecutionPolicy } from "../../src/research/policy.js";
import { bindResearchTask, makeResearchTask } from "../../src/research/task-identity.js";
import { researchHead, scriptedResearchDriver as scriptedDriver } from "../fixtures/research.js";
import { equation } from "../fixtures/problems.js";

function fixture() {
  const problem = createProblem(equation, "run-planner"), branch = parseRecord("Branch", { schemaVersion: 1, version: 1, id: "b", runId: problem.runId, problemId: problem.id, assumptions: [], coverage: "pending", validityStatus: "current" });
  const store = new ResearchStore(mkdtempSync(join(tmpdir(), "mm-research-planner-"))), head = researchHead(problem.runId); head.rootProblemId = problem.id; head.lifecycle = "running";
  store.initialize(head, [{ kind: "problem", id: problem.id, data: problem }, { kind: "branch", id: branch.id, data: branch }]);
  initializeResearchAuthorization(store, resolveExecutionPolicy(parseConfig({ schemaVersion: 1, runRoot: "runs", provider: { mode: "mock" } }), "research"));
  const proposal = { problemId: problem.id, branchId: branch.id, goal: "直接求解全部根", method: "direct" as const, parameters: { strategy: "direct" }, assumptions: [], dependsOn: [], reason: "原目标", obligation: problem.goal.obligations[0]!, sourceRefs: [] };
  const route = proposeResearchRoute(store, proposal).result.route;
  const planner = (epochId: string) => {
    const identity = { epochId, routeId: route.id, planRevision: `bootstrap-${epochId}`, nodeKey: "planner" }, task = makeResearchTask(problem.runId, problem, "orchestrator", branch, identity);
    store.transact("planner_fixture", {}, tx => { tx.head.currentEpochId = epochId; tx.put("epoch", epochId, { runId: problem.runId, branchId: branch.id, routeId: route.id, phase: "planning" }, 0); tx.put("task", task.id, task, 0); bindResearchTask(tx, task, identity); }); return task;
  };
  const plan = { reason: "核验具体义务", inputVersion: problem.version, nodes: [{ key: "solve", role: "solver" as const, goal: "核验原目标全部解", dependsOn: [], inputEvidenceIds: [], allowedTools: ["math_calculate"], expectedOutput: "公开候选及仍未覆盖义务" }] };
  return { store, problem, branch, route, proposal, planner, plan };
}
test("actual Pi failure feedback drives a versioned cases or lemma plan instead of repeating the original request", async () => {
  for (const method of ["cases", "lemma"] as const) {
    const { store, problem, branch, route, proposal, planner, plan } = fixture();
    try {
      const firstPlanner = planner("e1"), firstPayload: ResearchPlanSubmission = { plan, diagnosis: { routeId: route.id, expectedRouteRevision: 1, validityGeneration: 0, summary: "先直接求解", gaps: [], sourceRefs: [], action: "continue" } };
      const first = await executeResearchTask(store, firstPlanner, { context: { problem, branch, task: firstPlanner, claims: [], evidence: [], reviews: [] }, planSchema: ResearchPlanSubmissionSchema, driverFactory: () => scriptedDriver([fauxAssistantMessage([fauxToolCall("submit_plan", firstPayload)], { stopReason: "toolUse" }), fauxAssistantMessage([fauxText('{"submitted":true}')])], `planner-first-${method}`) }, payload => submitResearchPlan(store, firstPlanner, payload));
      assert.ok(first!.events.includes("tool_execution_end"));
      const initialPlan = store.get("plan", store.get("task", firstPlanner.id)!.data.outputIds[0])!.data, solver = store.get<Task>("task", initialPlan.taskIds[0])!.data;
      await assert.rejects(executeResearchTask(store, solver, { context: { problem, branch, task: solver, claims: [], evidence: [], reviews: [] }, driverFactory: () => scriptedDriver([fauxAssistantMessage([fauxText("未完成推导")], { stopReason: "length" })], `failed-solver-${method}`) }, () => { throw new Error("截断输出不得提交"); }));
      recordResearchProgress(store, { epochId: "e1", routeId: route.id, evidenceIds: [], claimIds: [], refutationIds: [] });
      const failed = store.list({ kind: "attempt" }).find(record => record.data.taskId === solver.id)!;
      const ref = { kind: "attempt" as const, id: failed.id, version: failed.revision, sha256: failed.sha256, validityGeneration: 0 };
      const secondPlanner = planner("e2"), revision = store.get("route", route.id)!.revision;
      const payload: ResearchPlanSubmission = { plan: { ...plan, parentPlanId: initialPlan.id, reason: `修复 ${problem.goal.obligations[0]}；来源 ${failed.id}`, nodes: [{ ...plan.nodes[0]!, key: "repair", goal: method === "cases" ? "分情况核验遗漏的原域义务" : "建立覆盖缺口的辅助引理" }] }, diagnosis: { routeId: route.id, expectedRouteRevision: revision, validityGeneration: 0, summary: "直接路线的实际输出被截断，没有有效候选", gaps: [problem.goal.obligations[0]!], sourceRefs: [ref], action: method, nextRoute: { ...proposal, goal: "新方法的展示标题", method, parameters: { strategy: method }, parentRouteId: route.id, sourceRefs: [ref], reason: `源自失败 ${failed.id}` } } };
      const before = store.head().stateVersion;
      assert.throws(() => submitResearchPlan(store, { ...secondPlanner, role: "solver" }, payload), /role permission/);
      assert.throws(() => submitResearchPlan(store, secondPlanner, { ...payload, diagnosis: { ...payload.diagnosis, expectedRouteRevision: revision + 1 } }), /version/);
      assert.throws(() => submitResearchPlan(store, secondPlanner, { ...payload, diagnosis: { ...payload.diagnosis, sourceRefs: [], nextRoute: { ...payload.diagnosis.nextRoute!, sourceRefs: [] } } }), /source-linked/);
      assert.throws(() => submitResearchPlan(store, secondPlanner, { ...payload, plan: { ...payload.plan!, nodes: [{ ...payload.plan!.nodes[0]!, allowedTools: ["shell"] }] } }), /permissions/);
      assert.equal(store.head().stateVersion, before); assert.equal(store.head().counts.routes, 1);
      let projected: any;
      const second = await executeResearchTask(store, secondPlanner, { context: { problem, branch, task: secondPlanner, claims: [], evidence: [], reviews: [], feedback: { failedAttempt: ref, unresolvedObligations: payload.diagnosis.gaps } }, planSchema: ResearchPlanSubmissionSchema, driverFactory: (_task, context) => { projected = context; return scriptedDriver([fauxAssistantMessage([fauxToolCall("submit_plan", payload)], { stopReason: "toolUse" }), fauxAssistantMessage([fauxText('{"submitted":true}')])], `planner-repair-${method}`); } }, value => submitResearchPlan(store, secondPlanner, value));
      assert.notEqual(first!.instanceId, second!.instanceId); assert.deepEqual(projected.feedback.failedAttempt, ref);
      const next = store.list({ kind: "route" }).find(record => record.id !== route.id)!;
      assert.equal(next.data.method, method); assert.equal(next.data.parentRouteId, route.id); assert.equal(store.list({ kind: "branch" }).length, 1);
      const saved = store.list({ kind: "scope_status" }).find(record => record.data.authorTaskId === secondPlanner.id && record.data.nextRouteId === next.id)!;
      assert.equal(saved.data.sourceRefs[0].id, failed.id); assert.equal(saved.data.gaps[0], problem.goal.obligations[0]);
      const version = store.head().stateVersion; const repeated = submitResearchPlan(store, secondPlanner, payload); assert.equal(repeated.nextRouteId, next.id); assert.equal(store.head().stateVersion, version); store.audit();
    } finally { store.close(); }
  }
});
