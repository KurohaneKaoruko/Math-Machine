import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { RunStore } from "../../src/storage/store.js";
import { submitCandidate, submitReview } from "../../src/verification/claims.js";
import { checkClaim } from "../../src/verification/gate.js";
import { parseRecord } from "../../src/domain/schemas.js";
const integer = (n: number) => ({ kind: "integer" as const, value: String(n) });
export function setupGate(operation = "equation") {
  const store = new RunStore(mkdtempSync(join(tmpdir(), "mm-gate-")));
  const problem = parseRecord("ProblemRevision", { schemaVersion: 1, id: "p1", runId: "r1", version: 1, original: "实数域求 x²−1=0 的全部解", mode: "solve", source: "user", variables: { x: { kind: "real" } }, quantifiers: [], assumptions: [], degeneracies: [], ambiguities: [], goal: { kind: operation === "equation" ? "all" : "prove", statement: "原目标", obligations: ["original_domain", "all_solutions"] }, operation, expression: { kind: "operation", op: "add", args: [{ kind: "operation", op: "power", args: [{ kind: "symbol", name: "x" }, integer(2)] }, integer(-1)] } });
  const branch = parseRecord("Branch", { schemaVersion: 1, id: "b1", runId: "r1", problemId: "p1", version: 1, assumptions: [], coverage: "pending", validityStatus: "current" });
  const tasks = ["solver", "skeptic", "verifier"].map(role => parseRecord("Task", { schemaVersion: 1, id: `task-${role}`, runId: "r1", problemId: "p1", branchId: "b1", role, goal: "测试", planId: "plan1", dependsOn: [], inputVersion: 1, inputDigest: "0".repeat(64), inputEvidenceIds: [], allowedTools: ["math_calculate"], expectedOutput: "公开提交", executionStatus: "running", taskOutcome: "none", attemptIds: [], outputIds: [] }));
  store.initialize({ runId: "r1", problems: [problem], branches: [branch], tasks, claims: [], reviews: [], evidence: [], attempts: [], artifacts: [], actions: [] });
  return { store, problem, branch, tasks, scope: { runId: "r1", problemId: "p1", branchId: "b1", taskId: "task-verifier", assumptions: [], seed: 1, allowedTools: ["math_calculate"] } };
}
test("independent original-goal gate accepts actual exact roots but not model consensus on a fabricated proof", async () => {
  for (const operation of ["equation", "prose"]) {
    const { store, tasks, scope } = setupGate(operation);
    const payload: any = { statement: "候选答案", derivation: ["公开推导"], conditions: [], scope: "original_goal", kind: "candidate", evidenceIds: [], dependsOn: [], values: [integer(-1), integer(1)] };
    assert.throws(() => submitCandidate(store, tasks[0]!, { ...payload, verificationMethod: "formal" }), /Invalid/);
    assert.throws(() => submitCandidate(store, tasks[0]!, { ...payload, evidenceIds: ["fabricated"] }), /Invalid evidence/);
    const claim = submitCandidate(store, tasks[0]!, payload);
    for (const task of tasks.slice(1)) submitReview(store, task, { claimId: claim.id, verdict: "accepted", checkedObligations: ["model_opinion_only"], gaps: [], suggestions: [], counterexampleEvidenceIds: [] });
    const result = await checkClaim(store, claim.id, scope);
    assert.equal(result.accepted, operation === "equation");
    assert.equal(store.snapshot().claims[0].kind, operation === "equation" ? "established" : "candidate");
    assert.notEqual(store.snapshot().claims[0].verificationMethod, "formal"); store.verify(); store.close();
  }
});
test("skeptic's omitted-root witness is recomputed against the original equation", async () => {
  const { store, tasks, scope } = setupGate();
  const claim = submitCandidate(store, tasks[0]!, { statement: "只有根 1", derivation: [], conditions: [], scope: "original_goal", kind: "candidate", evidenceIds: [], dependsOn: [], values: [integer(1)] });
  submitReview(store, tasks[1]!, { claimId: claim.id, verdict: "rejected", checkedObligations: [], gaps: ["遗漏 -1"], suggestions: ["补根"], counterexampleEvidenceIds: [], counterexamples: [integer(-1)] });
  submitReview(store, tasks[2]!, { claimId: claim.id, verdict: "accepted", checkedObligations: [], gaps: [], suggestions: [], counterexampleEvidenceIds: [] });
  const result = await checkClaim(store, claim.id, scope);
  assert.equal(result.accepted, false); assert.equal(result.conflict, true);
  assert.equal(store.snapshot().tasks[0].taskOutcome, "partial"); store.close();
});
