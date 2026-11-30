import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { solve, singleSolve, demoDriverFactory } from "../../src/api/index.js";
import { mathFixtures } from "../../src/evaluation/suite.js";
test("single-role baseline uses exactly one real Pi instance across parameter cases, no reviewers or multi-run answers", async () => {
  const fixture = mathFixtures.find(f => f.id === "parameter-degeneration")!, root = mkdtempSync(join(tmpdir(), "mm-baseline-"));
  const multi = await solve({ directory: join(root, "multi"), problem: mathFixtures[0]!.problem, driverFactory: demoDriverFactory });
  let calls = 0;
  const state = await singleSolve({ directory: join(root, "single"), problem: fixture.problem, driverFactory: (task, context) => {
    calls++; assert.equal(task.role, "solver"); const serialized = JSON.stringify(context);
    for (const claim of multi.claims) assert.ok(!serialized.includes(claim.id)); assert.ok(!serialized.includes(multi.runId));
    const driver = demoDriverFactory(task, context), original = driver.streamFn;
    return { ...driver, streamFn: (model, request, options) => {
      const text = JSON.stringify(request); assert.ok(!text.includes(multi.runId)); assert.ok(!text.includes('"name":"submit_plan"')); assert.ok(!text.includes('"name":"submit_review"'));
      return original(model, request, options);
    } };
  } });
  assert.equal(state.mathematicalOutcome, "established", state.error); assert.equal(calls, 2);
  assert.equal(new Set(state.roleSessions.map((s: any) => s.instanceId)).size, 1); assert.equal(state.reviews.length, 0); assert.equal(state.plans.length, 0);
  assert.ok(state.attempts.some((a: any) => a.kind === "math_tool")); assert.ok(state.roleSessions.every((s: any) => s.turns >= 3));
});
