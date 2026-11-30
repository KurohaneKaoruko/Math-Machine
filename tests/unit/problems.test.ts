import test from "node:test";
import assert from "node:assert/strict";
import { createProblem, appendInterpretation, GOAL_OBLIGATIONS } from "../../src/domain/problems.js";
import { equation } from "../fixtures/problems.js";
import { RunStore, digest } from "../../src/storage/store.js";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
test("one, all, exists and unique retain original text but require different host-defined obligations", () => {
  const obligations = new Set<string>();
  for (const kind of ["one", "all", "exists", "unique"] as const) {
    const problem = createProblem({ ...equation, goal: { ...equation.goal, kind, obligations: [] } }, "r1");
    assert.equal(problem.original, equation.original); assert.deepEqual(problem.goal.obligations, GOAL_OBLIGATIONS[kind]);
    obligations.add(JSON.stringify(problem.goal.obligations));
  }
  assert.equal(obligations.size, 4);
});
test("interpretation revisions append immutable original linkage and keep domains/quantifiers consistent", () => {
  const store = new RunStore(mkdtempSync(join(tmpdir(), "mm-problems-")));
  const parent = createProblem({ ...equation, variables: { x: { kind: "unspecified" } } }, "r1");
  const original = digest(parent); store.initialize({ runId: "r1", problems: [parent] });
  assert.throws(() => store.update("overwrite", {}, s => { s.problems[0].original = "伪造问题"; }), /Immutable/);
  const revised = appendInterpretation(store, parent.id, { x: { kind: "complex" } });
  assert.equal(digest(store.snapshot().problems[0]), original); assert.equal(revised.original, parent.original);
  assert.equal(revised.version, 2); assert.equal(revised.parentId, parent.id); assert.deepEqual(revised.ambiguities, []);
  assert.throws(() => appendInterpretation(store, parent.id, { foreign: { kind: "real" } }), /Invalid/); store.verify(); store.close();
});
