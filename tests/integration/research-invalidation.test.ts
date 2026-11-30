import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createProblem } from "../../src/domain/problems.js";
import { parseRecord } from "../../src/domain/schemas.js";
import { parseConfig } from "../../src/runtime/config.js";
import { ResearchStore } from "../../src/storage/research-store.js";
import { domainMetadataId } from "../../src/storage/domain-keys.js";
import { initializeResearchAuthorization } from "../../src/research/authorization.js";
import { resolveExecutionPolicy } from "../../src/research/policy.js";
import { invalidateResearchRecord, processResearchInvalidation, researchRecordCurrent, researchValidity, ResearchValidityError } from "../../src/research/validity.js";
import { executeResearchTask } from "../../src/research/execution.js";
import { makeResearchTask, bindResearchTask } from "../../src/research/task-identity.js";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { submitCandidate, submitReview } from "../../src/verification/claims.js";
import { checkClaim } from "../../src/verification/gate.js";
import { readGateInput, commitGateDecision } from "../../src/verification/gate-repository.js";
import { makeTask } from "../../src/workflow/tasks.js";
import { mathRegistry } from "../../src/tools/registry.js";
import { researchHead, scriptedResearchDriver as scriptedDriver } from "../fixtures/research.js";
import { equation } from "../fixtures/problems.js";

const integer = (value: string) => ({ kind: "integer" as const, value });
const candidate = { statement: "共享引理", derivation: ["公开推导"], conditions: [], scope: "lemma" as const, kind: "candidate" as const, evidenceIds: [], dependsOn: [], values: [integer("1")], lemmaGoal: { operation: "equation" as const, expression: equation.expression!, goal: { kind: "one" as const, statement: "至少存在一个根" } } };
function fixture() {
  const problem = createProblem(equation, "run-invalidation"), branch = parseRecord("Branch", { schemaVersion: 1, version: 1, id: "b", runId: problem.runId, problemId: problem.id, assumptions: [], validityStatus: "current", coverage: "pending" });
  const store = new ResearchStore(mkdtempSync(join(tmpdir(), "mm-research-invalidation-")));
  const head = researchHead(problem.runId); head.rootProblemId = problem.id; head.lifecycle = "running"; head.currentEpochId = "e";
  const state = { runId: problem.runId, problems: [problem] };
  const solver = makeTask(state, "solver", branch, "solver", "plan"), skeptic = makeTask(state, "skeptic", branch, "skeptic", "plan"), verifier = makeTask(state, "verifier", branch, "verifier", "plan");
  const identity = { epochId: "e", routeId: "route", planRevision: "new-work", nodeKey: "next" }, nextTask = makeResearchTask(problem.runId, problem, "solver", branch, identity);
  store.initialize(head, [{ kind: "problem", id: problem.id, data: problem }, { kind: "branch", id: branch.id, data: branch }, ...[solver, skeptic, verifier].map(task => ({ kind: "task" as const, id: task.id, data: task }))]);
  initializeResearchAuthorization(store, resolveExecutionPolicy(parseConfig({ schemaVersion: 1, runRoot: "runs", provider: { mode: "mock" } }), "research"));
  store.transact("scopes", {}, tx => { tx.put("epoch", "e", { runId: problem.runId, branchId: branch.id, phase: "created" }); tx.put("route", "route", { runId: problem.runId, branchId: branch.id }); tx.put("task", nextTask.id, nextTask, 0); bindResearchTask(tx, nextTask, identity); });
  const scope = { runId: problem.runId, problemId: problem.id, branchId: branch.id, taskId: verifier.id, epochId: "e", assumptions: [], seed: 1, allowedTools: ["math_calculate"] };
  const approve = (claimId: string) => { for (const task of [skeptic, verifier]) submitReview(store, task, { claimId, verdict: "accepted", checkedObligations: [], gaps: [], suggestions: [], counterexampleEvidenceIds: [] }); };
  return { store, problem, branch, solver, verifier, nextTask, scope, approve };
}
test("withdrawal commits an immediate validity barrier; large reverse closures invalidate in bounded resumable batches", async () => {
  const { store, problem, branch, solver, nextTask, scope, approve } = fixture(); let reopened: ResearchStore | undefined;
  try {
    const lemma = submitCandidate(store, solver, candidate); approve(lemma.id); assert.equal((await checkClaim(store, lemma.id, scope)).accepted, true);
    const { lemmaGoal: _lemmaGoal, ...rootCandidate } = candidate;
    const leaf = submitCandidate(store, solver, { ...rootCandidate, scope: "original_goal", statement: "使用共享引理的原目标候选", values: [integer("-1"), integer("1")], dependsOn: [lemma.id] });
    approve(leaf.id); assert.equal((await checkClaim(store, leaf.id, scope)).accepted, true);
    const gateInput = readGateInput(store, leaf.id, scope), originalReview = store.get("review", store.get("claim", leaf.id)!.data.reviewIds[0])!;
    const template = store.get("claim", leaf.id)!.data;
    for (let i = 0; i < 170; i += 10) store.transact("large_shared_dependency_fixture", {}, tx => {
      for (let j = i; j < i + 10; j++) { const id = `dependent-${j}`; tx.put("claim", id, { ...template, id, kind: "candidate", reviewIds: [], dependsOn: [lemma.id] }, 0); tx.link("claim", id, "depends_on", "claim", lemma.id); }
    });
    store.transact("task_dependency", {}, tx => tx.link("task", nextTask.id, "depends_on", "claim", lemma.id));
    const before = store.head(), withdrawal = invalidateResearchRecord(store, "claim", lemma.id, "shared_lemma_withdrawn", { withdrawn: true, actionKey: "withdraw-once" });
    assert.equal(store.head().validityGeneration, before.validityGeneration + 1);
    const after = store.head().stateVersion; assert.equal(invalidateResearchRecord(store, "claim", lemma.id, "shared_lemma_withdrawn", { withdrawn: true, actionKey: "withdraw-once" }).duplicate, true); assert.equal(store.head().stateVersion, after);
    assert.ok(withdrawal.result.jobId); assert.equal(store.get("claim", leaf.id)!.data.validityStatus, "current");
    store.readView(view => assert.equal(researchRecordCurrent({ head: view.head(), get: view.get }, "claim", leaf.id), false));
    assert.throws(() => commitGateDecision(store, gateInput, { accepted: true, exact: true, conflict: false, empirical: false, gaps: [], checked: problem.goal.obligations, evidenceIds: [], counterexamples: [], originalNegation: false }, scope), ResearchValidityError);
    let dispatched = 0;
    await assert.rejects(executeResearchTask(store, nextTask, { context: { problem, branch, task: nextTask, claims: [], reviews: [], evidence: [] }, driverFactory: () => { dispatched++; return scriptedDriver([], "blocked"); } }, () => {}), ResearchValidityError);
    assert.equal(dispatched, 0);
    const args = { problemId: problem.id, branchId: branch.id, request: { operation: "evaluate", expression: integer("42") } };
    await assert.rejects(mathRegistry(store).execute("math_calculate", args, scope), ResearchValidityError);
    const firstSequence = store.head().stateVersion;
    for (let i = 0; i < 3; i++) { const result = processResearchInvalidation(store, 7); assert.ok(result.processedEdges <= 7); }
    const directory = store.directory; store.close(); reopened = new ResearchStore(directory);
    let batches = 3;
    while (reopened.readView(view => researchValidity({ head: view.head(), get: view.get }).pendingJobs)) { processResearchInvalidation(reopened, 7); assert.ok(++batches < 300); }
    assert.ok(batches > 170); assert.equal(reopened.get("claim", lemma.id)!.data.validityStatus, "withdrawn");
    assert.equal(reopened.get("claim", leaf.id)!.data.validityStatus, "stale");
    for (let i = 0; i < 170; i++) assert.equal(reopened.get("claim", `dependent-${i}`)!.data.validityStatus, "stale");
    assert.equal(reopened.get("scope_status", domainMetadataId("staleTask", nextTask.id))!.data.value, true);
    assert.deepEqual(reopened.get("review", originalReview.id), originalReview);
    for (let after = firstSequence; ; ) { const page = reopened.commits(after, 128); if (!page.length) break; for (const commit of page) assert.ok(commit.changes.length <= 16, `changes=${commit.changes.length}`); after = page.at(-1)!.sequence; }
    reopened.audit();
  } finally { if (reopened) reopened.close(); else store.close(); }
});
test("a real worker finishing across withdrawal retains charged output as stale evidence, never as a reusable cache entry", async () => {
  const { store, problem, nextTask, scope } = fixture();
  try {
    const registry = mathRegistry(store, { beforeExecution: () => { setImmediate(() => invalidateResearchRecord(store, "task", nextTask.id, "input_withdrawn")); return "attempt-in-flight"; } });
    const result = await registry.execute("math_calculate", { problemId: problem.id, branchId: scope.branchId, request: { operation: "evaluate", expression: integer("42") } }, { ...scope, taskId: nextTask.id }) as { evidenceId: string };
    assert.equal(store.get("attempt", "attempt-in-flight")!.data.executionStatus, "succeeded");
    assert.equal(store.get("evidence", result.evidenceId)!.data.validityStatus, "stale"); assert.equal(store.list({ kind: "cache" }).length, 0);
    assert.equal(store.usage("global", problem.runId).toolExecutions, 1);
    while (store.readView(view => researchValidity({ head: view.head(), get: view.get }).pendingJobs)) processResearchInvalidation(store, 1);
    assert.equal(store.get("evidence", result.evidenceId)!.data.validityStatus, "stale"); store.audit();
  } finally { store.close(); }
});
test("a gate input from an earlier validity generation cannot be accepted even after the barrier drains", () => {
  const { store, solver, scope } = fixture();
  try {
    const first = submitCandidate(store, solver, candidate), second = submitCandidate(store, solver, { ...candidate, statement: "另一独立引理" });
    const input = readGateInput(store, second.id, scope);
    invalidateResearchRecord(store, "claim", first.id, "independent_change");
    while (store.readView(view => researchValidity({ head: view.head(), get: view.get }).pendingJobs)) processResearchInvalidation(store);
    assert.throws(() => commitGateDecision(store, input, { accepted: true, exact: true, conflict: false, empirical: false, gaps: [], checked: [], evidenceIds: [], counterexamples: [], originalNegation: false }, scope), ResearchValidityError);
    assert.equal(store.get("claim", second.id)!.data.kind, "candidate"); store.audit();
  } finally { store.close(); }
});
test("withdrawal while the actual gate worker is running prevents late acceptance", async () => {
  const { store, solver, scope, approve } = fixture();
  try {
    const lemma = submitCandidate(store, solver, candidate); approve(lemma.id); assert.equal((await checkClaim(store, lemma.id, scope)).accepted, true);
    const { lemmaGoal: _lemmaGoal, ...rootCandidate } = candidate;
    const leaf = submitCandidate(store, solver, { ...rootCandidate, scope: "original_goal", values: [integer("-1"), integer("1")], dependsOn: [lemma.id] }); approve(leaf.id);
    let interrupted = false;
    store.onCommit = event => { if (!interrupted && event.type === "research_budget_reserved" && (event.payload as any).kind === "math_tool") { interrupted = true; setImmediate(() => invalidateResearchRecord(store, "claim", lemma.id, "withdraw_during_gate", { withdrawn: true })); } };
    await assert.rejects(checkClaim(store, leaf.id, scope), ResearchValidityError); assert.equal(interrupted, true);
    assert.notEqual(store.get("claim", leaf.id)!.data.kind, "established");
    while (store.readView(view => researchValidity({ head: view.head(), get: view.get }).pendingJobs)) processResearchInvalidation(store);
    assert.equal(store.get("claim", leaf.id)!.data.validityStatus, "stale"); assert.equal(store.list({ kind: "review" }).length, 4); store.audit();
  } finally { store.close(); }
});
test("a Pi session cannot reuse its old context after a generation change has already drained", async () => {
  const { store, problem, branch, solver, nextTask } = fixture();
  try {
    const lemma = submitCandidate(store, solver, candidate);
    const driver = scriptedDriver([fauxAssistantMessage([fauxToolCall("submit_candidate", candidate)], { stopReason: "toolUse" })], "old-context"), stream = driver.streamFn;
    driver.streamFn = (...args) => {
      invalidateResearchRecord(store, "claim", lemma.id, "context_changed");
      while (store.readView(view => researchValidity({ head: view.head(), get: view.get }).pendingJobs)) processResearchInvalidation(store);
      return stream(...args);
    };
    await assert.rejects(executeResearchTask(store, nextTask, { context: { problem, branch, task: nextTask, claims: [], evidence: [], reviews: [] }, driverFactory: () => driver }, payload => submitCandidate(store, nextTask, payload)));
    assert.equal(store.list({ kind: "claim" }).length, 1); assert.equal(store.get("task", nextTask.id)!.data.executionStatus, "failed");
    assert.equal(store.usage("global", problem.runId).modelRequests, 1); store.audit();
  } finally { store.close(); }
});
