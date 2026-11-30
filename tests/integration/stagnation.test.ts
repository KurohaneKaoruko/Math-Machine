import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { solve, demoDriverFactory } from "../../src/api/index.js";
import { equation } from "../fixtures/problems.js";
test("unchanged candidates and repeated cached requests terminate at the configured no-new-evidence threshold", async () => {
  const state = await solve({ directory: mkdtempSync(join(tmpdir(), "mm-stall-")), problem: { ...equation, operation: "identity", rhs: equation.expression, goal: { kind: "unique", statement: "故意不给可建立的目标", obligations: [] } }, maxPlanningRounds: 20, stagnationLimit: 2, driverFactory: demoDriverFactory });
  assert.equal(state.lifecycle, "completed", state.error); assert.equal(state.mathematicalOutcome, "partial");
  assert.equal(state.plans.length, 3); assert.equal(state.routeProgress[state.branches[0].id].stagnantRounds, 2);
  assert.equal(state.branchTermination[state.branches[0].id], "no_new_evidence_stagnation");
  assert.equal(state.attempts.filter((a: any) => a.kind === "math_tool").length, 1); assert.ok(state.candidateFingerprints.some((f: any) => f.count === 3));
});
