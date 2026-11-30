import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { RunStore } from "../../src/storage/store.js";
import { withdrawClaim } from "../../src/verification/invalidation.js";
test("withdrawing a shared lemma atomically invalidates all descendants, queues rechecks and preserves unrelated history", () => {
  const store = new RunStore(mkdtempSync(join(tmpdir(), "mm-invalidate-")));
  const claim = (id: string, dependsOn: string[] = []) => ({ id, authorTaskId: `task-${id}`, branchId: "b", problemId: "p", statement: `${id} 的历史推导`, derivation: ["原推导"], version: 1, dependsOn, evidenceIds: [], kind: "established", verificationMethod: "exact-check", reviewStatus: "accepted", validityStatus: "current", coverage: { complete: true, missingObligations: [] } });
  const claims = [claim("lemma"), claim("a", ["lemma"]), claim("b", ["lemma"]), claim("c", ["a"]), claim("unrelated")];
  store.initialize({ claims, evidence: [], branches: [{ id: "b", validityStatus: "current", coverage: "complete" }], tasks: claims.map(c => ({ id: c.authorTaskId, taskOutcome: "established", executionStatus: "succeeded", dependsOn: [], inputEvidenceIds: [] })), acceptedClaimIds: claims.map(c => c.id), mathematicalOutcome: "established" });
  const unrelated = structuredClone(store.snapshot().claims[4]);
  const result = withdrawClaim(store, "lemma", "共享引理发现反例");
  assert.deepEqual(new Set(result.affected), new Set(["lemma", "a", "b", "c"]));
  const state = store.snapshot(); assert.deepEqual(state.acceptedClaimIds, ["unrelated"]);
  assert.equal(state.claims[0].validityStatus, "withdrawn");
  for (const c of state.claims.slice(1, 4)) { assert.equal(c.validityStatus, "stale"); assert.deepEqual(c.derivation, ["原推导"]); }
  assert.deepEqual(state.claims[4], unrelated); assert.equal(state.revalidationQueue.length, 4);
  assert.equal(state.validityHistory[0].record.kind, "established");
  assert.ok(state.tasks.every((t: any) => t.executionStatus === "succeeded")); store.verify(); store.close();
});
