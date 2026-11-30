import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createAssistantMessageEventStream, fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import type { Driver } from "../../src/agents/runner.js";
import type { PublicContext } from "../../src/agents/roles.js";
import { createProblem } from "../../src/domain/problems.js";
import { parseRecord, type Role, type Task } from "../../src/domain/schemas.js";
import { parseConfig } from "../../src/runtime/config.js";
import { ResearchStore } from "../../src/storage/research-store.js";
import { domainMetadataId } from "../../src/storage/domain-repository.js";
import { initializeResearchAuthorization } from "../../src/research/authorization.js";
import { executeResearchTask } from "../../src/research/execution.js";
import { ResearchBudgetError } from "../../src/research/budget.js";
import { resolveExecutionPolicy } from "../../src/research/policy.js";
import { bindResearchTask, makeResearchTask } from "../../src/research/task-identity.js";
import { submitPlan } from "../../src/workflow/plans.js";
import { submitCandidate, submitReview } from "../../src/verification/claims.js";
import { researchHead, scriptedResearchDriver as scriptedDriver } from "../fixtures/research.js";
import { equation } from "../fixtures/problems.js";

function fixture(maxRoleTurns = 12, modelRequests = 48) {
  const problem = createProblem(equation, "run-execution"), branch = parseRecord("Branch", { schemaVersion: 1, version: 1, id: "b", runId: problem.runId, problemId: problem.id, assumptions: [], validityStatus: "current", coverage: "pending" });
  const store = new ResearchStore(mkdtempSync(join(tmpdir(), "mm-research-execution-")));
  const head = researchHead(problem.runId); head.rootProblemId = problem.id; head.currentEpochId = "e"; head.lifecycle = "running";
  store.initialize(head, [{ kind: "problem", id: problem.id, data: problem }, { kind: "branch", id: branch.id, data: branch }]);
  const policy = resolveExecutionPolicy(parseConfig({ schemaVersion: 1, runRoot: "runs", provider: { mode: "mock" }, execution: { epoch: { maxRoleTurns, modelRequests }, cleanupTimeoutMs: 50 } }), "research");
  initializeResearchAuthorization(store, policy);
  store.transact("scopes", {}, tx => {
    tx.put("epoch", "e", { runId: problem.runId, branchId: branch.id, phase: "created" });
    tx.put("route", "route", { runId: problem.runId, branchId: branch.id });
    tx.put("configuration", "configuration", { config: { retry: { maxAttempts: 2, baseDelayMs: 0 } } });
  });
  const make = (role: Role) => {
    const identity = { epochId: "e", routeId: "route", planRevision: `plan-${role}`, nodeKey: role };
    const task = makeResearchTask(problem.runId, problem, role, branch, identity);
    store.transact("task", {}, tx => { tx.put("task", task.id, task, 0); bindResearchTask(tx, task, identity); }); return task;
  };
  const context = (task: Task): PublicContext => ({ problem, branch, task, claims: store.list({ kind: "claim" }).map(row => row.data), evidence: store.list({ kind: "evidence" }).map(row => row.data), reviews: store.list({ kind: "review" }).map(row => row.data) });
  const run = (task: Task, driver: Driver, submit: (payload: any) => unknown, signal?: AbortSignal) => executeResearchTask(store, task, { context: context(task), driverFactory: () => driver, signal }, submit);
  return { store, problem, branch, make, run };
}
const done = () => fauxAssistantMessage([fauxText('{"submitted":true}')]);
const candidate = { statement: "候选根", derivation: ["公开推导，仍须独立核验"], conditions: [], scope: "original_goal", kind: "candidate", evidenceIds: [], dependsOn: [], values: [{ kind: "integer", value: "1" }] };
test("research roles have separate Pi instances, scoped identities and governed submission loops", async () => {
  const { store, make, run, problem } = fixture();
  try {
    const planner = make("orchestrator"), solver = make("solver"), skeptic = make("skeptic"), verifier = make("verifier");
    const planned = await run(planner, scriptedDriver([fauxAssistantMessage([fauxToolCall("submit_plan", { reason: "明确路线", nodes: [{ key: "solve", role: "solver", goal: "精确候选", dependsOn: [], inputEvidenceIds: [], allowedTools: ["math_calculate"], expectedOutput: "候选" }] })], { stopReason: "toolUse" }), done()], "research-planner"), payload => submitPlan(store, planner, payload));
    const solved = await run(solver, scriptedDriver([fauxAssistantMessage([fauxToolCall("submit_candidate", candidate)], { stopReason: "toolUse" }), done()], "research-solver"), payload => submitCandidate(store, solver, payload));
    const claimId = store.get("task", solver.id)!.data.outputIds[0];
    const review = { claimId, verdict: "inconclusive", checkedObligations: [], gaps: ["尚无原目标证书"], suggestions: ["继续精确核验"], counterexampleEvidenceIds: [] };
    const results = await Promise.all([skeptic, verifier].map(task => run(task, scriptedDriver([fauxAssistantMessage([fauxToolCall("submit_review", review)], { stopReason: "toolUse" }), done()], `research-${task.role}`), payload => submitReview(store, task, payload))));
    assert.equal(new Set([planned, solved, ...results].map(result => result!.instanceId)).size, 4);
    for (const result of [planned, solved, ...results]) { assert.ok(result!.events.includes("agent_start")); assert.ok(result!.events.includes("tool_execution_end")); }
    assert.equal(store.list({ kind: "review" }).length, 2); assert.equal(store.get("claim", claimId)!.data.verificationMethod, "none");
    assert.equal(store.usage("global", problem.runId).modelRequests, 8); assert.equal(store.usage("epoch", "e").modelRequests, 8);
    const lifecycle = store.commits(0, 128).filter(commit => commit.type === "pi_lifecycle");
    assert.equal(lifecycle.filter(commit => (commit.payload as any).event === "agent_start").length, 4);
    assert.equal(lifecycle.filter(commit => (commit.payload as any).event === "agent_end").length, 4);
    for (const task of [planner, solver, skeptic, verifier]) assert.equal(store.get("task", task.id)!.data.executionStatus, "succeeded");
    store.audit();
  } finally { store.close(); }
});
test("truncation and role turn limits record failures and never execute incomplete candidate calls", async () => {
  for (const stopReason of ["length", "toolUse"] as const) {
    const { store, make, run, problem, branch } = fixture(1); const task = make("solver"); let submissions = 0;
    try {
      const call = stopReason === "length" ? fauxToolCall("submit_candidate", candidate) : fauxToolCall("math_calculate", { problemId: problem.id, branchId: branch.id, request: { operation: "evaluate", expression: { kind: "integer", value: "42" } } });
      await assert.rejects(run(task, scriptedDriver([fauxAssistantMessage([call], { stopReason })], `research-${stopReason}`), payload => { submissions++; return submitCandidate(store, task, payload); }));
      assert.equal(submissions, 0); assert.equal(store.list({ kind: "claim" }).length, 0);
      assert.equal(store.get("task", task.id)!.data.executionStatus, "failed");
      assert.equal(store.usage("global", problem.runId).modelRequests, 1);
      assert.equal(store.usage("global", problem.runId).toolExecutions, stopReason === "toolUse" ? 1 : 0);
      store.audit();
    } finally { store.close(); }
  }
});
test("request governance preserves the original local budget error and blocks the next model dispatch", async () => {
  const { store, make, run, problem } = fixture(12, 1); const task = make("solver"); let requests = 0;
  try {
    const driver = scriptedDriver([fauxAssistantMessage([fauxText("{")]), done()], "research-local-budget"), stream = driver.streamFn;
    driver.streamFn = (...args) => { requests++; return stream(...args); };
    await assert.rejects(run(task, driver, () => {}), error => error instanceof ResearchBudgetError && error.local);
    assert.equal(requests, 1); assert.equal(store.usage("global", problem.runId).modelRequests, 1);
    assert.equal(store.list({ kind: "claim" }).length, 0); store.audit();
  } finally { store.close(); }
});
test("a finite transient retry is separately reserved without creating a host-owned tool loop", async () => {
  const { store, make, run, problem } = fixture(); const task = make("solver"); let requests = 0;
  try {
    const driver = scriptedDriver([fauxAssistantMessage([fauxToolCall("submit_candidate", candidate)], { stopReason: "toolUse" }), done()], "research-retry"), stream = driver.streamFn;
    driver.streamFn = (...args) => { requests++; if (requests === 1) throw new Error("network disconnected"); return stream(...args); };
    await run(task, driver, payload => submitCandidate(store, task, payload));
    assert.equal(requests, 3); assert.equal(store.usage("global", problem.runId).modelRequests, 3);
    assert.deepEqual(store.list({ kind: "attempt" }).map(attempt => attempt.data.executionStatus), ["failed", "succeeded", "succeeded"]); store.audit();
  } finally { store.close(); }
});
test("a provider ignoring abort during stream acquisition or iteration cannot hold the role indefinitely", async () => {
  for (const stage of ["acquisition", "iteration"] as const) {
    const { store, make, run, problem } = fixture(); const task = make("solver"); const controller = new AbortController();
    try {
      const driver = scriptedDriver([], `research-hung-${stage}`); driver.streamFn = () => {
        setImmediate(() => controller.abort(new Error("user requested pause")));
        return stage === "acquisition" ? new Promise<never>(() => {}) : createAssistantMessageEventStream();
      };
      const started = Date.now(); await assert.rejects(run(task, driver, () => {}, controller.signal), /pause/); assert.ok(Date.now() - started < 2000);
      assert.equal(store.get("task", task.id)!.data.executionStatus, "cancelled");
      assert.equal(store.usage("global", problem.runId).modelRequests, 1); assert.equal(store.list({ kind: "claim" }).length, 0);
      assert.equal(store.list({ kind: "attempt" })[0]!.data.executionStatus, "cancelled"); store.audit();
    } finally { store.close(); }
  }
});
test("forged research identity is rejected with no model dispatch", async () => {
  const { store, make, run } = fixture(); const task = make("solver"); let requests = 0;
  try {
    const binding = store.get("scope_status", domainMetadataId("researchTask", task.id))!;
    store.transact("bad_identity_fixture", {}, tx => tx.put("scope_status", binding.id, { ...binding.data, epochId: "foreign" }, binding.revision));
    const driver = scriptedDriver([], "research-identity"); driver.streamFn = () => { requests++; throw new Error("must not dispatch"); };
    await assert.rejects(run(task, driver, () => {}), /identity/); assert.equal(requests, 0);
  } finally { store.close(); }
});
