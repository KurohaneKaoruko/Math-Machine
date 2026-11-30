import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { coreSuite, mathFixtures, suiteDigest } from "../../src/evaluation/suite.js";
import { exactValue, judgeFixture } from "../../src/evaluation/oracle.js";
test("new versioned mathematical suite retains unsupported items and an oracle independent of Harness success", () => {
  assert.equal(coreSuite.version, "1.0.0"); assert.match(suiteDigest(), /^[a-f0-9]{64}$/); assert.equal(mathFixtures.length, 12);
  assert.ok(mathFixtures.some(f => !f.inScope)); assert.equal(new Set(mathFixtures.map(f => f.id)).size, mathFixtures.length);
  const fixture = mathFixtures[0]!;
  const fake = { mathematicalOutcome: "established", claims: [{ id: "wrong", scope: "original_goal", validityStatus: "current" }], acceptedClaimIds: ["wrong"], answers: { wrong: { values: [{ kind: "integer", value: "0" }] } } };
  assert.equal(judgeFixture(fixture, fake).correctlyResolved, false); assert.equal(judgeFixture(fixture, fake).accepted[0].correct, false);
  assert.equal(exactValue({ kind: "operation", op: "negate", args: [{ kind: "constant", name: "i" }] }), "0,-1");
});
test("every capability scenario maps to a concrete automated test or explicit acceptance item", () => {
  const root = "openspec/changes/rebuild-pi-math-agent-harness/specs", map = JSON.parse(readFileSync("evaluation/scenario-map.json", "utf8"));
  let count = 0;
  for (const spec of readdirSync(root)) for (const match of readFileSync(join(root, spec, "spec.md"), "utf8").matchAll(/^#### Scenario: (.+)$/gm)) {
    count++; const target = map[match[1]!]; assert.ok(target, match[1]); assert.ok(target.startsWith("验收:") || existsSync(target), target);
  }
  assert.ok(count >= 50);
});
test("parameter oracle requires both distinct cases and rejects a nonzero complement answer", () => {
  const fixture = mathFixtures.find(f => f.id === "parameter-degeneration")!;
  const state: any = { mathematicalOutcome: "established", claims: ["a", "b"].map(id => ({ id, scope: "original_goal", validityStatus: "current", problemId: "zero" })), acceptedClaimIds: ["a", "b"], problems: [{ id: "zero", parameterAssumptions: { a: "zero" } }, { id: "nonzero", parameterAssumptions: { a: "nonzero" } }], answers: { a: { solutionKind: "all_except", values: [] }, b: { solutionKind: "all_except", values: [] } } };
  assert.equal(judgeFixture(fixture, state).correctlyResolved, false, "同一零参数情形的两份答案不覆盖非零情形");
  state.claims[1].problemId = "nonzero"; state.answers.b.values = [{ kind: "integer", value: "0" }];
  assert.equal(judgeFixture(fixture, state).accepted[1]!.correct, false, "非零情形不能接受排除 0 的补集");
  state.answers.b.solutionKind = "finite";
  assert.equal(judgeFixture(fixture, state).correctlyResolved, true);
});
