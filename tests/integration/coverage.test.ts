import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { solve, demoDriverFactory, type ProblemInput } from "../../src/api/index.js";
import { scriptedDriver } from "../../src/agents/runner.js";
import { equation } from "../fixtures/problems.js";
const integer = (n: number) => ({ kind: "integer" as const, value: String(n) });
const x = { kind: "symbol" as const, name: "x" };
test("out-of-domain or false-premise counterexamples cannot overturn an exact finite/original-premise check", async () => {
  for (const finite of [true, false]) {
    const problem: ProblemInput = { ...equation, operation: "predicate", variables: { x: finite ? { kind: "finite", values: ["1", "2"] } : { kind: "integer" } }, searchRange: { start: 0, end: 2 }, predicate: { kind: "less_than", left: integer(0), right: x }, premises: [{ kind: "less_than", left: integer(0), right: x }], goal: { kind: "prove", statement: "正数在正数前提下为正", obligations: [] } };
    const state = await solve({ directory: mkdtempSync(join(tmpdir(), "mm-coverage-")), problem, driverFactory: (task, context) => task.role !== "skeptic" ? demoDriverFactory(task, context) : scriptedDriver([
      fauxAssistantMessage([fauxToolCall("submit_review", { claimId: (context.feedback as any).claimId, verdict: "accepted", checkedObligations: [], gaps: [], suggestions: [], counterexampleEvidenceIds: [], counterexamples: [integer(0), integer(-1)] })], { stopReason: "toolUse" }), fauxAssistantMessage('{"submitted":true}')
    ], "out-of-domain") });
    assert.equal(state.lifecycle, "completed", state.error); assert.equal(state.refutations?.length ?? 0, 0);
    assert.equal(state.mathematicalOutcome, finite ? "established" : "partial");
  }
});
test("the original rational singularity is not rescued by citing a successful reduced equation calculation", async () => {
  const expression: any = { kind: "operation", op: "divide", args: [equation.expression, { kind: "operation", op: "add", args: [x, integer(-1)] }] };
  const state = await solve({ directory: mkdtempSync(join(tmpdir(), "mm-singularity-")), problem: { ...equation, expression }, driverFactory: (task, context) => task.role !== "solver" ? demoDriverFactory(task, context) : scriptedDriver([
    fauxAssistantMessage([fauxToolCall("submit_candidate", { statement: "错误约分答案", derivation: ["忽略了原式排除点"], conditions: [], scope: "original_goal", kind: "candidate", evidenceIds: [], dependsOn: [], values: [integer(-1), integer(1)] })], { stopReason: "toolUse" }), fauxAssistantMessage('{"submitted":true}')
  ], "singularity-mock") });
  assert.equal(state.mathematicalOutcome, "partial"); assert.ok(state.claims[0].coverage.missingObligations.includes("invalid_original_domain_witness"));
  const checks = state.evidence.filter((e: any) => e.parameters.operation === "verify_solution");
  assert.deepEqual(checks[0].parameters.expression, expression); assert.equal(checks[0].result.complete, false);
});
