import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { solve, demoDriverFactory } from "../../src/api/index.js";
import { scriptedDriver } from "../../src/agents/runner.js";
import { RunStore } from "../../src/storage/store.js";
import { equation } from "../fixtures/problems.js";
test("parallel reviews preserve late approval as old history but cannot revive a counterexample-invalidated candidate", { timeout: 10000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), "mm-review-race-"));
  let verifierStarted!: () => void, skepticDone!: () => void;
  const verifierReady = new Promise<void>(r => verifierStarted = r), conflictCommitted = new Promise<void>(r => skepticDone = r);
  const call = (name: string, args: any) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
  const done = fauxAssistantMessage('{"submitted":true}');
  const state = await solve({ directory, problem: equation, maxPlanningRounds: 1, driverFactory: (task, context) => {
    if (task.role === "orchestrator") return demoDriverFactory(task, context);
    if (task.role === "solver") return scriptedDriver([call("submit_candidate", { statement: "只有根 1", derivation: [], conditions: [], scope: "original_goal", kind: "candidate", dependsOn: [], evidenceIds: [], values: [{ kind: "integer", value: "1" }] }), done], "race-solver");
    const review = { claimId: (context.feedback as any).claimId, verdict: "accepted", checkedObligations: [], gaps: [], suggestions: [], counterexampleEvidenceIds: [] };
    if (task.role === "verifier") return scriptedDriver([async () => { verifierStarted(); await conflictCommitted; return call("submit_review", review); }, done], "late-verifier");
    return scriptedDriver([async () => { await verifierReady; return call("submit_review", { ...review, verdict: "rejected", gaps: ["遗漏 -1"], suggestions: ["重新求完整根集"], counterexamples: [{ kind: "integer", value: "-1" }] }); }, () => {
      const reader = new RunStore(directory, true); try { assert.equal(reader.snapshot().claims[0].validityStatus, "stale"); } finally { reader.close(); } skepticDone(); return done;
    }], "fast-skeptic");
  } });
  assert.equal(state.lifecycle, "completed", state.error); assert.equal(state.mathematicalOutcome, "partial");
  assert.equal(state.claims[0].validityStatus, "stale"); assert.equal(state.acceptedClaimIds.length, 0);
  assert.equal(state.reviews.length, 2); assert.ok(state.reviews.some((r: any) => r.verdict === "accepted"));
  assert.equal(state.conflicts[0].reason, "independently_checked_counterexample");
});
