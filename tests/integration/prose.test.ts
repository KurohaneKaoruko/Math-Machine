import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { solve, demoDriverFactory } from "../../src/api/index.js";
import { scriptedDriver } from "../../src/agents/runner.js";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { equation } from "../fixtures/problems.js";
test("a general prose proof is retained as a public draft with explicit unsupported obligations", async () => {
  const directory = mkdtempSync(join(tmpdir(), "mm-prose-"));
  const state = await solve({ directory, problem: { ...equation, original: "证明一个未提供可执行证书的一般命题", operation: "prose", goal: { kind: "prove", statement: "一般命题", obligations: ["missing_general_argument"] } }, driverFactory: (task, context) => task.role !== "solver" ? demoDriverFactory(task, context) : scriptedDriver([
    fauxAssistantMessage([fauxToolCall("submit_candidate", { statement: "一般证明草稿", derivation: ["公开草稿：关键归纳步骤尚待证明。"], conditions: [], scope: "original_goal", kind: "candidate", evidenceIds: [], dependsOn: [] })], { stopReason: "toolUse" }), fauxAssistantMessage('{"submitted":true}')
  ], "prose-mock") });
  assert.equal(state.lifecycle, "completed"); assert.equal(state.mathematicalOutcome, "partial");
  assert.equal(state.claims[0].kind, "candidate"); assert.equal(state.claims[0].verificationMethod, "none");
  assert.equal(state.claims[0].reviewStatus, "accepted"); assert.equal(state.claims[0].coverage.complete, false);
  assert.ok(state.claims[0].coverage.missingObligations.includes("unsupported_original_goal_certificate"));
  assert.match(readFileSync(join(directory, "report.md"), "utf8"), /关键归纳步骤尚待证明/);
});
