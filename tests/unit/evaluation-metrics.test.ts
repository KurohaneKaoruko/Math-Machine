import test from "node:test";
import assert from "node:assert/strict";
import { metricsFor, type EvaluationRow } from "../../src/evaluation/metrics.js";
import { resourceSummary } from "../../src/runtime/resources.js";
function row(id: string, correct: boolean | null, accepted: boolean, resolved: boolean, inScope = true): EvaluationRow {
  return { fixtureId: id, inScope, directory: "unused", runId: null, lifecycle: "completed", mathematicalOutcome: resolved ? "established" : "unresolved", terminationReason: null, durationMs: 10, judgment: { correctlyResolved: resolved, accepted: accepted ? [{ id, correct, accepted }] : [], candidates: [{ id, correct, accepted }], foundCounterexample: false, hasKnownCounterexample: false, pendingManualOracle: correct === null && accepted ? 1 : 0, oracle: "hand counted" }, resources: resourceSummary({ attempts: [] }) };
}
test("hand-counted metrics expose exact denominators, unsupported cases, unknown costs and engineering/mathematical separation", () => {
  const rows = [row("correct", true, true, true), row("false-accepted", false, true, false), row("wrong-rejected", false, false, false), row("manual", null, true, false, false)];
  rows[1]!.resources.billedCostUsd = null; rows[1]!.judgment.hasKnownCounterexample = true; rows[1]!.judgment.foundCounterexample = true;
  const m = metricsFor(rows);
  assert.deepEqual(m.correctlyResolvedRate, { numerator: 1, denominator: 4, value: .25 });
  assert.equal(m.inScopeResolvedRate.denominator, 3); assert.equal(m.acceptedAnswerCorrectness.value, .5); assert.equal(m.falseAcceptanceRate.value, .5);
  assert.equal(m.counterexampleDiscoveryRate.value, 1); assert.equal(m.unresolvedRate.value, .75); assert.equal(m.engineeringCompletionRate.value, 1); assert.equal(m.acceptedAnswersPendingManualOracle, 1); assert.equal(m.resources.billedCostUsd, null);
});
test("empty metric denominators are null rather than fabricated perfect scores", () => {
  const m = metricsFor([]); for (const field of [m.correctlyResolvedRate, m.acceptedAnswerCorrectness, m.falseAcceptanceRate, m.counterexampleDiscoveryRate, m.unresolvedRate]) assert.equal(field.value, null);
});
test("unreadable execution accounting is unknown instead of fabricated zero usage", () => {
  const failed = row("unreadable", false, false, false); failed.lifecycle = "failed"; failed.resourceAccountingComplete = false;
  const m = metricsFor([failed]);
  assert.equal(m.resources.modelRequests, null); assert.equal(m.resources.billedCostUsd, null); assert.equal(m.resources.estimatedCostUsd, null);
  assert.deepEqual(m.unknownResourceFixtureIds, ["unreadable"]); assert.equal(m.resources.wallTimeMs, 10);
});
