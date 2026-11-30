import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { solve, demoDriverFactory, type ProblemInput } from "../../src/api/index.js";
import { equation } from "../fixtures/problems.js";
const integer = (n: number) => ({ kind: "integer" as const, value: String(n) });
const x = { kind: "symbol" as const, name: "x" };
async function run(problem: ProblemInput) { return solve({ directory: mkdtempSync(join(tmpdir(), "mm-routes-")), problem, driverFactory: demoDriverFactory }); }
test("proof, finite enumeration, construction and counterexample routes keep original domains and goal scope", async () => {
  const square = { kind: "operation" as const, op: "power" as const, args: [x, integer(2)] };
  const finite: ProblemInput = { ...equation, original: "在 {-2,-1,0,1,2} 检查 x²≥0", operation: "predicate", expression: undefined, variables: { x: { kind: "finite", values: ["-2", "-1", "0", "1", "2"] } }, predicate: { kind: "less_equal", left: integer(0), right: square }, goal: { kind: "prove", statement: "有限域内非负", obligations: [] } };
  delete finite.expression;
  const proof = await run(finite); assert.equal(proof.mathematicalOutcome, "established", proof.error);
  const construction = await run({ ...finite, operation: "construction", predicate: { kind: "equal", left: square, right: integer(4) }, goal: { kind: "construct", statement: "构造 x²=4 的见证", obligations: [] } });
  assert.equal(construction.mathematicalOutcome, "established", construction.error);
  const counterexample = await run({ ...finite, variables: { x: { kind: "integer" } }, searchRange: { start: 0, end: 40 }, predicate: { kind: "prime", expression: { kind: "operation", op: "add", args: [square, x, integer(41)] } }, goal: { kind: "disprove", statement: "反驳恒为素数", obligations: [] } });
  assert.equal(counterexample.mathematicalOutcome, "refuted", counterexample.error);
  const identity = await run({ ...equation, operation: "identity", expression: { kind: "operation", op: "multiply", args: [{ kind: "operation", op: "add", args: [x, integer(-1)] }, { kind: "operation", op: "add", args: [x, integer(1)] }] }, rhs: equation.expression, goal: { kind: "prove", statement: "证明平方差恒等式", obligations: [] } });
  assert.equal(identity.mathematicalOutcome, "established", identity.error);
});
test("a*x=0 creates explicit zero/nonzero parameter cases; the zero case has all real solutions", async () => {
  const state = await run({ ...equation, original: "实参数 a，实数 x，求 a*x=0 全部解", parameters: { a: { kind: "real" } }, degeneracies: ["a=0", "a≠0"], expression: { kind: "operation", op: "multiply", args: [{ kind: "symbol", name: "a" }, x] } });
  assert.equal(state.lifecycle, "completed", state.error); assert.equal(state.mathematicalOutcome, "established");
  assert.equal(state.parameterCoverage[0].total, 2);
  const branches = state.branches.filter((b: any) => b.validityStatus === "current"); assert.equal(branches.length, 2);
  for (const branch of branches) {
    const p = state.problems.find((p: any) => p.id === branch.problemId), c = state.claims.find((c: any) => c.branchId === branch.id);
    assert.equal(state.answers[c.id].solutionKind, p.parameterAssumptions.a === "zero" ? "all_except" : "finite");
    assert.equal(state.answers[c.id].values.length, p.parameterAssumptions.a === "zero" ? 0 : 1);
  }
});
