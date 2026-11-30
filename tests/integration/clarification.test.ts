import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { solve, resume, demoDriverFactory } from "../../src/api/index.js";
import { equation } from "../fixtures/problems.js";
test("x²+1=0 waits for domain clarification and resumes as a new immutable interpretation", async () => {
  const directory = mkdtempSync(join(tmpdir(), "mm-clarify-"));
  const problem: any = structuredClone(equation); problem.original = "求 x²+1=0"; problem.variables.x.kind = "unspecified"; problem.expression.args[1].value = "1";
  const first = await solve({ directory, problem, driverFactory: demoDriverFactory });
  assert.equal(first.lifecycle, "awaiting_input"); assert.equal(first.roleSessions.length, 0); assert.equal(first.attempts.length, 0);
  await assert.rejects(resume({ directory, driverFactory: demoDriverFactory, answers: { domains: {} } }), /resolve all/);
  const final = await resume({ directory, driverFactory: demoDriverFactory, answers: { domains: { x: { kind: "complex" } } } });
  assert.ok(final.schemaVersion === 1); assert.equal(final.lifecycle, "completed", final.error); assert.equal(final.mathematicalOutcome, "established");
  assert.equal(final.problems.length, 2); assert.deepEqual(final.problems[0], first.problems[0]);
  assert.equal(final.problems[1].source, "clarification"); assert.equal(final.problems[1].variables.x.kind, "complex");
  assert.equal(final.answers[final.claims[0].id].values.length, 2);
});
