import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { research, demoDriverFactory, type ProblemInput } from "../../src/api/index.js";
import { equation } from "../fixtures/problems.js";
test("research preserves finite observations, conjectures, open questions and next steps without proving an infinite claim", async () => {
  const directory = mkdtempSync(join(tmpdir(), "mm-research-"));
  const problem: ProblemInput = { ...equation, original: "研究整数 n 的 n²+n+41 是否总为素数", variables: { n: { kind: "integer" } }, operation: "predicate", expression: undefined, searchRange: { start: 0, end: 39 }, predicate: { kind: "prime", expression: { kind: "operation", op: "add", args: [{ kind: "operation", op: "power", args: [{ kind: "symbol", name: "n" }, { kind: "integer", value: "2" }] }, { kind: "symbol", name: "n" }, { kind: "integer", value: "41" }] } }, goal: { kind: "explore", statement: "研究素性猜想", obligations: [] } }; delete problem.expression;
  const state = await research({ directory, problem, driverFactory: demoDriverFactory, execution: { mode: "bounded" } });
  assert.equal(state.lifecycle, "completed", state.error); assert.equal(state.problems[0].mode, "research");
  assert.equal(state.mathematicalOutcome, "partial"); assert.equal(state.acceptedClaimIds.length, 0);
  assert.deepEqual(new Set(state.claims.map((c: any) => c.kind)), new Set(["observation", "conjecture", "open_question"]));
  assert.equal(state.claims.find((c: any) => c.kind === "observation").verificationMethod, "empirical");
  assert.ok(state.researchEntries.every((r: any) => r.nextSteps.length && r.boundaryExploration.length && r.equivalentRewrites.length));
  const report = readFileSync(join(directory, "report.md"), "utf8");
  for (const kind of ["established", "observation", "conjecture", "open_question"]) assert.ok(report.includes(`结果分类：${kind}`));
});
