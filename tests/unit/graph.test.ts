import test from "node:test";
import assert from "node:assert/strict";
import { validateProofGraph, requireTaskScope } from "../../src/verification/graph.js";
test("proof graphs reject missing, cross-run, cross-condition references and cyclic claims/tasks/evidence", () => {
  const base = { runId: "r", problemId: "p", branchId: "b" };
  const task = { ...base, id: "t", role: "solver", inputDigest: "hash", inputVersion: 1, dependsOn: [], inputEvidenceIds: [] };
  const claim = { ...base, id: "c", authorTaskId: "t", conditions: [], dependsOn: [], evidenceIds: [], reviewIds: [] };
  const state: any = { runId: "r", problems: [{ id: "p", runId: "r" }], branches: [{ id: "b", assumptions: [] }], tasks: [task], claims: [claim], evidence: [], attempts: [], reviews: [] };
  assert.equal(validateProofGraph(state).nodes, 2); requireTaskScope(state, task);
  const rejects = (mutate: (s: any) => void, pattern: RegExp) => { const s = structuredClone(state); mutate(s); assert.throws(() => validateProofGraph(s), pattern); };
  rejects(s => s.claims[0].evidenceIds.push("invented"), /Missing/);
  rejects(s => s.tasks[0].runId = "foreign", /cross-run/);
  rejects(s => { s.claims.push({ ...claim, id: "foreign", branchId: "other" }); s.claims[0].dependsOn.push("foreign"); }, /Cross-condition/);
  rejects(s => { s.claims.push({ ...claim, id: "c2", dependsOn: ["c"] }); s.claims[0].dependsOn.push("c2"); }, /Cyclic/);
  rejects(s => s.tasks[0].dependsOn.push("t"), /Cyclic/);
  rejects(s => s.claims[0].conditions.push("a != 0"), /conditions/);
  assert.throws(() => requireTaskScope(state, { ...task, inputVersion: 2 }), /stale/);
});
