import assert from "node:assert/strict";
import test from "node:test";
import { compile } from "@earendil-works/pi-schema";
import { assertJson, exportSchemas, parseRecord, validateReferences, type Records } from "../../src/domain/schemas.js";

const base = { schemaVersion: 1 as const, runId: "run-1" };
const scope = { ...base, problemId: "problem-1", branchId: "branch-1" };
const coverage = { problemVersion: 1, domain: "real", checkedObligations: [], missingObligations: ["completeness"], complete: false };
const fixtures: Records = {
  ProblemRevision: { ...base, id: "problem-1", version: 1, original: "求 x²−1=0 的全部实根", mode: "solve", source: "user", variables: { x: { kind: "real" } }, quantifiers: [], assumptions: [], degeneracies: [], ambiguities: [], goal: { kind: "all", statement: "求全部实根", obligations: ["validity", "completeness"] }, operation: "equation", expression: { kind: "operation", op: "add", args: [{ kind: "operation", op: "power", args: [{ kind: "symbol", name: "x" }, { kind: "integer", value: "2" }] }, { kind: "integer", value: "-1" }] } },
  Branch: { ...base, id: "branch-1", problemId: "problem-1", version: 1, assumptions: [], coverage: "pending", validityStatus: "current" },
  Task: { ...scope, id: "task-1", role: "solver", goal: "求解", planId: "plan-1", dependsOn: [], inputVersion: 1, inputDigest: "a".repeat(64), inputEvidenceIds: [], allowedTools: ["math.solve"], expectedOutput: "candidate", executionStatus: "pending", taskOutcome: "none", attemptIds: [], outputIds: [] },
  PlanRevision: { ...scope, id: "plan-1", version: 1, taskIds: ["task-1"], reason: "精确代数路线" },
  ClaimRevision: { ...scope, id: "claim-1", version: 1, authorTaskId: "task-1", statement: "根为 ±1", derivation: ["因式分解"], conditions: ["x∈R"], scope: "original_goal", kind: "candidate", dependsOn: [], evidenceIds: ["evidence-1"], reviewIds: [], verificationMethod: "none", coverage, reviewStatus: "pending", validityStatus: "current" },
  Review: { ...scope, id: "review-1", authorTaskId: "task-1", claimId: "claim-1", claimVersion: 1, verdict: "inconclusive", checkedObligations: [], gaps: ["缺完整性检查"], suggestions: ["独立计算根集"], counterexampleEvidenceIds: [] },
  Evidence: { ...scope, id: "evidence-1", attemptId: "attempt-1", sourceTaskId: "task-1", tool: "math.solve", toolVersion: "1", artifactPath: "objects/abc.json", sha256: "b".repeat(64), parameters: { coefficients: [1, 0, -1] }, result: { roots: ["-1", "1"] }, verificationMethod: "none", coverage, validityStatus: "current" },
  ExecutionAttempt: { ...scope, id: "attempt-1", taskId: "task-1", kind: "math_tool", origin: "real_tool", key: "calculation-1", executionStatus: "succeeded", replay: "safe", parameters: {}, output: { roots: ["-1", "1"] }, startedAt: "2026-11-30T00:00:00Z", finishedAt: "2026-11-30T00:00:01Z", durationMs: 1000, usageKnown: false, costUsd: null, reservedCostUsd: null },
};

for (const kind of Object.keys(fixtures) as (keyof Records)[]) {
  test(`${kind}: accepts fixture, returns a copy and exports consumable JSON Schema`, () => {
    const value = parseRecord(kind, fixtures[kind]);
    assert.deepEqual(value, fixtures[kind]);
    assert.notEqual(value, fixtures[kind]);
    const exported = JSON.parse(JSON.stringify(exportSchemas()[kind]));
    assert.equal(compile(exported).check(value), true);
  });
  test(`${kind}: rejects invalid schema version, types, unknown fields and invalid IDs`, () => {
    for (const patch of [{ schemaVersion: 2 }, { runId: 42 }, { invented: true }, { id: "../escape" }]) {
      assert.throws(() => parseRecord(kind, { ...fixtures[kind], ...patch }), new RegExp(kind));
    }
  });
}

test("references must resolve in the same run, branch and problem revision", () => {
  const records = Object.values(fixtures);
  const index = new Map(records.map(value => [value.id, value]));
  for (const record of records) validateReferences(record, index);
  assert.throws(() => validateReferences({ ...fixtures.ClaimRevision, evidenceIds: ["missing"] }, index), /reference/);
  for (const patch of [{ runId: "other" }, { branchId: "other" }, { problemId: "other" }]) {
    const changed = new Map(index);
    changed.set("evidence-1", { ...fixtures.Evidence, ...patch });
    assert.throws(() => validateReferences(fixtures.ClaimRevision, changed), /reference/);
  }
});

test("invalid mathematical syntax and false state aliases are rejected", () => {
  assert.throws(() => parseRecord("ProblemRevision", { ...fixtures.ProblemRevision, expression: { kind: "shell", command: "id" } }));
  assert.throws(() => parseRecord("ProblemRevision", { ...fixtures.ProblemRevision, expression: { kind: "rational", numerator: "1", denominator: "0" } }));
  assert.throws(() => parseRecord("Task", { ...fixtures.Task, executionStatus: "proved" }));
  assert.throws(() => parseRecord("ClaimRevision", { ...fixtures.ClaimRevision, verificationMethod: "model_consensus" }));
});

test("non-JSON values, accessors, cycles and excessive nesting are rejected before validation", () => {
  const cyclic: unknown[] = []; cyclic.push(cyclic);
  let nested: unknown = 1;
  for (let i = 0; i < 70; i++) nested = [nested];
  for (const value of [NaN, Infinity, undefined, new Date(), cyclic, nested, { get secret() { throw new Error("must not run"); } }, JSON.parse('{"__proto__":{}}')]) {
    assert.throws(() => assertJson(value));
  }
});
