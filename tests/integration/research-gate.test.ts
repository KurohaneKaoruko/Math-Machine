import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createProblem } from "../../src/domain/problems.js";
import { parseRecord, type Task } from "../../src/domain/schemas.js";
import type { ProblemInput } from "../../src/workflow/solve.js";
import { makeTask } from "../../src/workflow/tasks.js";
import { submitCandidate, submitReview } from "../../src/verification/claims.js";
import { checkClaim } from "../../src/verification/gate.js";
import { ResearchStore } from "../../src/storage/research-store.js";
import { parseConfig } from "../../src/runtime/config.js";
import { initializeResearchAuthorization } from "../../src/research/authorization.js";
import { resolveExecutionPolicy } from "../../src/research/policy.js";
import { researchHead } from "../fixtures/research.js";
import { equation } from "../fixtures/problems.js";
import { prepareResearchSemantics } from "../../src/research/semantics.js";
import { commitResearchCompletion, evaluateResearchCompletion } from "../../src/research/completion.js";
import { invalidateResearchRecord, processResearchInvalidation, researchValidity } from "../../src/research/validity.js";

const integer = (value: string) => ({ kind: "integer" as const, value });
const n = { kind: "symbol" as const, name: "n" };
const universal: ProblemInput = { ...equation, original: "所有整数 n，n²+n+41 恒为素数？", variables: { n: { kind: "integer" } }, operation: "predicate", searchRange: { start: 0, end: 3 }, predicate: { kind: "prime", expression: { kind: "operation", op: "add", args: [{ kind: "operation", op: "power", args: [n, integer("2")] }, n, integer("41")] } }, goal: { kind: "prove", statement: "所有原域元素均满足谓词", obligations: [] } };
function fixture(input: ProblemInput = equation, assumptions: string[] = []) {
  const problem = createProblem(input, "run-gate"), branch = parseRecord("Branch", { schemaVersion: 1, version: 1, id: "b", runId: problem.runId, problemId: problem.id, assumptions, validityStatus: "current", coverage: "pending" });
  const store = new ResearchStore(mkdtempSync(join(tmpdir(), "mm-research-gate-")));
  const head = researchHead(problem.runId); head.rootProblemId = problem.id; head.lifecycle = "running"; head.currentEpochId = "e";
  const state = { runId: problem.runId, problems: [problem] };
  const solver = makeTask(state, "solver", branch, "solve", "plan"), skeptic = makeTask(state, "skeptic", branch, "skeptic", "plan"), verifier = makeTask(state, "verifier", branch, "verifier", "plan");
  store.initialize(head, [{ kind: "problem", id: problem.id, data: problem }, { kind: "branch", id: branch.id, data: branch }, ...[solver, skeptic, verifier].map(task => ({ kind: "task" as const, id: task.id, data: task }))]);
  initializeResearchAuthorization(store, resolveExecutionPolicy(parseConfig({ schemaVersion: 1, runRoot: "runs", provider: { mode: "mock" } }), "research"));
  store.transact("epoch", {}, tx => tx.put("epoch", "e", { runId: problem.runId, branchId: branch.id, phase: "created" }));
  prepareResearchSemantics(store);
  const scope = { runId: problem.runId, problemId: problem.id, branchId: branch.id, taskId: verifier.id, epochId: "e", assumptions, seed: 1, allowedTools: ["math_calculate"] };
  const review = (task: Task, claimId: string, witnesses: ReturnType<typeof integer>[] = []) => submitReview(store, task, { claimId, verdict: "accepted", checkedObligations: ["模型意见，不代替证书"], gaps: [], suggestions: [], counterexampleEvidenceIds: [], counterexamples: witnesses });
  const refutations = () => store.list({ kind: "scope_status" }).filter(row => row.data.name === "refutations").map(row => row.data.value);
  return { store, problem, solver, skeptic, verifier, scope, review, refutations };
}
const candidate = { statement: "待核验候选", derivation: ["公开推导"], conditions: [], scope: "original_goal" as const, kind: "candidate" as const, evidenceIds: [], dependsOn: [], values: [integer("1")] };
test("indexed gate recomputes omitted solutions but never calls them a refutation of the original equation", async () => {
  const { store, solver, skeptic, verifier, scope, review, refutations } = fixture();
  try {
    const claim = submitCandidate(store, solver, candidate); review(skeptic, claim.id, [integer("-1")]); review(verifier, claim.id);
    const result = await checkClaim(store, claim.id, scope);
    assert.equal(result.accepted, false); assert.equal(result.conflict, true); assert.equal(result.originalRefuted, false);
    assert.equal(refutations()[0].target, "candidate"); assert.equal(refutations()[0].global, false); assert.equal(refutations()[0].coverage.originalNegation, false);
    assert.equal(store.head().lifecycle, "running"); assert.equal(store.get("claim", claim.id)!.data.validityStatus, "stale");
    while (store.readView(view => researchValidity({ head: view.head(), get: view.get }).pendingJobs)) processResearchInvalidation(store);
    assert.equal(evaluateResearchCompletion(store).complete, false); store.audit();
  } finally { store.close(); }
});
test("original-domain universal counterexamples are scoped, source-linked and distinguish extra assumptions", async () => {
  for (const assumptions of [[], ["n 非负（附加文字假设）"]]) {
    const { store, solver, skeptic, verifier, scope, review, refutations, problem } = fixture(universal, assumptions);
    try {
      const claim = submitCandidate(store, solver, { ...candidate, conditions: assumptions });
      review(skeptic, claim.id, [integer("40")]); review(verifier, claim.id);
      const result = await checkClaim(store, claim.id, scope);
      assert.equal(result.accepted, false); assert.equal(result.refuted, true); assert.equal(result.originalRefuted, assumptions.length === 0);
      const refutation = refutations()[0];
      assert.equal(refutation.problemVersion, problem.version); assert.equal(refutation.rootProblemVersion, problem.version); assert.equal(refutation.goalKind, "prove");
      assert.deepEqual(refutation.assumptions, assumptions); assert.deepEqual(refutation.witnesses, [integer("40")]);
      assert.equal(refutation.global, assumptions.length === 0); assert.equal(refutation.coverage.originalPremises, assumptions.length === 0);
      assert.ok(refutation.evidenceIds.every((id: string) => store.get("evidence", id)?.data.validityStatus === "current"));
      assert.equal(store.head().lifecycle, "running");
      while (store.readView(view => researchValidity({ head: view.head(), get: view.get }).pendingJobs)) processResearchInvalidation(store);
      assert.equal(evaluateResearchCompletion(store).complete, assumptions.length === 0);
      if (!assumptions.length) { commitResearchCompletion(store); assert.equal(store.head().lifecycle, "completed"); assert.equal(store.head().mathematicalOutcome, "refuted"); }
      store.audit();
    } finally { store.close(); }
  }
});
test("counterexamples to an auxiliary proposition do not refute the immutable root problem", async () => {
  const { store, solver, skeptic, verifier, scope, review, refutations } = fixture(universal);
  try {
    const claim = submitCandidate(store, solver, { ...candidate, scope: "lemma", lemmaGoal: { operation: "predicate", predicate: universal.predicate!, goal: { kind: "prove", statement: "辅助命题" } } });
    review(skeptic, claim.id, [integer("40")]); review(verifier, claim.id);
    const result = await checkClaim(store, claim.id, scope);
    assert.equal(result.refuted, true); assert.equal(result.originalRefuted, false);
    assert.equal(refutations()[0].target, "lemma"); assert.equal(refutations()[0].global, false); store.audit();
  } finally { store.close(); }
});
test("a certified lemma is established only in its scope; finite observations are not universal proofs", async () => {
  const f = fixture();
  try {
    const claim = submitCandidate(f.store, f.solver, { ...candidate, scope: "lemma", lemmaGoal: { operation: "equation", expression: equation.expression!, goal: { kind: "one", statement: "至少一个根" } } });
    f.review(f.skeptic, claim.id); f.review(f.verifier, claim.id);
    assert.equal((await checkClaim(f.store, claim.id, f.scope)).accepted, true);
    const saved = f.store.get("claim", claim.id)!.data;
    assert.equal(saved.kind, "established"); assert.equal(saved.scope, "lemma"); assert.equal(f.store.head().mathematicalOutcome, "unresolved"); assert.equal(evaluateResearchCompletion(f.store).complete, false); f.store.audit();
  } finally { f.store.close(); }
  const g = fixture(universal);
  try {
    const claim = submitCandidate(g.store, g.solver, { ...candidate, kind: "observation" }); g.review(g.skeptic, claim.id); g.review(g.verifier, claim.id);
    const result = await checkClaim(g.store, claim.id, g.scope);
    assert.equal(result.accepted, false); assert.equal(result.originalRefuted, false);
    assert.equal(g.store.get("claim", claim.id)!.data.verificationMethod, "empirical"); assert.equal(evaluateResearchCompletion(g.store).complete, false); g.store.audit();
  } finally { g.store.close(); }
});
test("global completion requires every original semantic branch, reuses receipts without external work, and loses withdrawn coverage", async () => {
  const f = fixture({ ...equation, variables: { x: { kind: "unspecified" } } });
  try {
    const coverage = prepareResearchSemantics(f.store); assert.equal(coverage.total, 2); assert.equal(coverage.uncovered, 0); assert.equal(coverage.leaves.length, 2);
    for (let index = 0; index < coverage.leaves.length; index++) {
      const leaf = coverage.leaves[index]!, problem = f.store.get("problem", leaf.problemId)!.data, branch = f.store.get("branch", leaf.branchId)!.data;
      const state = { runId: problem.runId, problems: [problem] }, tasks = (["solver", "skeptic", "verifier"] as const).map(role => makeTask(state, role, branch, role, `leaf-${index}`));
      f.store.transact("semantic_review_fixture", {}, tx => { for (const task of tasks) tx.put("task", task.id, task, 0); tx.put("epoch", `leaf-epoch-${index}`, { runId: problem.runId, branchId: branch.id, phase: "executing" }, 0); tx.head.currentEpochId = `leaf-epoch-${index}`; });
      const claim = submitCandidate(f.store, tasks[0]!, { ...candidate, conditions: leaf.assumptions, values: [integer("-1"), integer("1")] });
      f.review(tasks[1]!, claim.id); f.review(tasks[2]!, claim.id);
      assert.equal((await checkClaim(f.store, claim.id, { ...f.scope, epochId: `leaf-epoch-${index}`, problemId: problem.id, branchId: branch.id, taskId: tasks[2]!.id, assumptions: branch.assumptions })).accepted, true);
      const before = f.store.usage("global", f.problem.runId), result = evaluateResearchCompletion(f.store);
      assert.deepEqual(f.store.usage("global", f.problem.runId), before); assert.equal(result.complete, index === 1); assert.equal(result.mathematicalOutcome, index === 1 ? "established" : "partial");
      assert.equal(result.remainingBranches.length, 1 - index);
    }
    const claimId = evaluateResearchCompletion(f.store).claims[0]!;
    invalidateResearchRecord(f.store, "claim", claimId, "撤回已接受覆盖", { withdrawn: true });
    assert.throws(() => evaluateResearchCompletion(f.store), /Stale/);
    while (f.store.readView(view => researchValidity({ head: view.head(), get: view.get }).pendingJobs)) processResearchInvalidation(f.store);
    assert.equal(evaluateResearchCompletion(f.store).complete, false); assert.equal(evaluateResearchCompletion(f.store).mathematicalOutcome, "partial"); f.store.audit();
  } finally { f.store.close(); }
});
test("parameter cases are required independently and truncated coverage cannot claim original completion", () => {
  const f = fixture({ ...equation, parameters: { a: { kind: "real" } } });
  try {
    const coverage = prepareResearchSemantics(f.store); assert.equal(coverage.total, 2); assert.deepEqual(coverage.leaves.map(leaf => f.store.get("problem", leaf.problemId)!.data.parameterAssumptions.a).sort(), ["nonzero", "zero"]);
    assert.equal(evaluateResearchCompletion(f.store).complete, false); f.store.audit();
  } finally { f.store.close(); }
  const limited = fixture({ ...equation, parameters: { a: { kind: "real" }, b: { kind: "real" }, c: { kind: "real" } } });
  try { const coverage = prepareResearchSemantics(limited.store); assert.equal(coverage.total, 8); assert.equal(coverage.leaves.length, 4); assert.equal(coverage.uncovered, 4); assert.equal(evaluateResearchCompletion(limited.store).complete, false); limited.store.audit(); } finally { limited.store.close(); }
});
test("indexed gate accepts complete exact roots without loading unrelated historical records", async () => {
  const { store, solver, skeptic, verifier, scope, review } = fixture();
  try {
    for (let i = 0; i < 300; i++) store.transact("history", {}, tx => tx.put("note", `note-${i}`, { text: "无关历史" }));
    const oldest = store.get("note", "note-0");
    const claim = submitCandidate(store, solver, { ...candidate, values: [integer("-1"), integer("1")] }); review(skeptic, claim.id); review(verifier, claim.id);
    await assert.rejects(checkClaim(store, claim.id, scope, { independentReview: false }), /independent role review/);
    const reads = store.metrics.rowsRead, result = await checkClaim(store, claim.id, scope);
    assert.equal(result.accepted, true); assert.ok(store.metrics.rowsRead - reads < 600, `reads=${store.metrics.rowsRead - reads}`);
    assert.deepEqual(store.get("note", "note-0"), oldest); assert.equal(store.get("claim", claim.id)!.data.coverage.complete, true); store.audit();
  } finally { store.close(); }
});
