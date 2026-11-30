import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { solve, demoDriverFactory } from "../../src/api/index.js";
import { equation } from "../fixtures/problems.js";
test("unattended real/complex interpretations remain conditional and branch limits leave explicit uncovered scope", async () => {
  for (const maxBranches of [1, 2]) {
    const problem: any = structuredClone(equation); problem.original = "求 x²+1=0"; problem.variables.x.kind = "unspecified"; problem.expression.args[1].value = "1";
    const state = await solve({ directory: mkdtempSync(join(tmpdir(), "mm-branches-")), problem, driverFactory: demoDriverFactory, unattended: true, maxBranches });
    assert.equal(state.lifecycle, "completed", state.error); assert.equal(state.interpretationCoverage.uncovered, 2 - maxBranches);
    const current = state.branches.filter((b: any) => b.validityStatus === "current"); assert.equal(current.length, maxBranches);
    assert.ok(current.every((b: any) => b.assumptions.length > 0));
    for (const branch of current) {
      const claim = state.claims.find((c: any) => c.branchId === branch.id), problem = state.problems.find((p: any) => p.id === branch.problemId);
      assert.deepEqual(claim.conditions, branch.assumptions);
      assert.equal(state.answers[claim.id].values.length, problem.variables.x.kind === "real" ? 0 : 2);
    }
    assert.equal(state.mathematicalOutcome, maxBranches === 2 ? "established" : "partial");
  }
});
