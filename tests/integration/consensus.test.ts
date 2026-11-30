import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { solve, demoDriverFactory } from "../../src/api/index.js";
import { scriptedDriver } from "../../src/agents/runner.js";
import { equation } from "../fixtures/problems.js";
test("unanimous model approval loses to one independently valid original-domain counterexample", async () => {
  const n = { kind: "symbol" as const, name: "n" }, integer = (value: string) => ({ kind: "integer" as const, value });
  const state = await solve({ directory: mkdtempSync(join(tmpdir(), "mm-consensus-")), problem: { ...equation, original: "断言所有整数 n，n²+n+41 是素数", variables: { n: { kind: "integer" } }, operation: "predicate", searchRange: { start: 0, end: 39 }, predicate: { kind: "prime", expression: { kind: "operation", op: "add", args: [{ kind: "operation", op: "power", args: [n, integer("2")] }, n, integer("41")] } }, goal: { kind: "prove", statement: "恒为素数", obligations: [] } }, driverFactory: (task, context) => task.role !== "skeptic" ? demoDriverFactory(task, context) : scriptedDriver([
    fauxAssistantMessage([fauxToolCall("submit_review", { claimId: (context.feedback as any).claimId, verdict: "accepted", checkedObligations: ["模型也表示同意"], gaps: [], suggestions: [], counterexampleEvidenceIds: [], counterexamples: [integer("40")] })], { stopReason: "toolUse" }), fauxAssistantMessage('{"submitted":true}')
  ], "consensus-skeptic") });
  assert.equal(state.lifecycle, "completed", state.error); assert.equal(state.mathematicalOutcome, "refuted");
  assert.ok(state.reviews.every((r: any) => r.verdict === "accepted")); assert.equal(state.acceptedClaimIds.length, 0);
  assert.equal(state.claims[0].validityStatus, "stale"); assert.deepEqual(state.refutations[0].witnesses[0], integer("40"));
  assert.ok(state.conflicts.length > 0); assert.equal(state.refutations[0].coverage.originalPremises, true);
});
