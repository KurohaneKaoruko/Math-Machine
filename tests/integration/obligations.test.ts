import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { solve, demoDriverFactory } from "../../src/api/index.js";
import { scriptedDriver } from "../../src/agents/runner.js";
import { equation } from "../fixtures/problems.js";
const integer = (n: number) => ({ kind: "integer", value: String(n) });
test("one/all/exists/unique require the original goal; missing, extra, illegal roots and lemma scope cannot pass", async () => {
  const cases: { goal: "one" | "all" | "exists" | "unique"; values: number[]; scope?: "lemma"; expected: boolean }[] = [
    { goal: "one", values: [1], expected: true }, { goal: "exists", values: [-1], expected: true },
    { goal: "all", values: [1], expected: false }, { goal: "all", values: [-1, 1, 2], expected: false },
    { goal: "one", values: [2], expected: false }, { goal: "exists", values: [], expected: false },
    { goal: "unique", values: [1], expected: false }, { goal: "all", values: [-1, 1], scope: "lemma", expected: false },
    { goal: "all", values: [-1, 1], expected: true },
  ];
  for (const fixture of cases) {
    const state = await solve({ directory: mkdtempSync(join(tmpdir(), "mm-obligations-")), problem: { ...equation, goal: { ...equation.goal, kind: fixture.goal } }, driverFactory: (task, context) => task.role !== "solver" ? demoDriverFactory(task, context) : scriptedDriver([
      fauxAssistantMessage([fauxToolCall("submit_candidate", { statement: "测试候选", derivation: [], conditions: [], scope: fixture.scope ?? "original_goal", kind: "candidate", evidenceIds: [], dependsOn: [], values: fixture.values.map(integer) })], { stopReason: "toolUse" }), fauxAssistantMessage('{"submitted":true}')
    ], `obligation-${fixture.goal}`) });
    assert.equal(state.lifecycle, "completed", state.error);
    assert.equal(state.mathematicalOutcome === "established", fixture.expected, JSON.stringify(fixture));
    assert.equal(state.claims[0].coverage.complete, fixture.expected);
    if (!fixture.expected) assert.ok(state.claims[0].coverage.missingObligations.length > 0);
  }
});
