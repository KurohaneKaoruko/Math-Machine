import test from "node:test";
import assert from "node:assert/strict";
import { assertEpistemicState, transitionExecution } from "../../src/domain/states.js";
test("execution, mathematical outcomes, empirical checks, reviews and validity stay orthogonal", () => {
  const claim: any = { id: "c", kind: "candidate", verificationMethod: "none", coverage: { complete: false, missingObligations: ["general_proof"] }, reviewStatus: "accepted", validityStatus: "current" };
  assertEpistemicState({ lifecycle: "completed", mathematicalOutcome: "unresolved", claims: [claim], tasks: [{ executionStatus: "succeeded", taskOutcome: "unresolved" }] });
  assertEpistemicState({ claims: [{ ...claim, kind: "observation", verificationMethod: "empirical" }] });
  assert.throws(() => assertEpistemicState({ claims: [{ ...claim, kind: "established" }] }), /Established/);
  assert.throws(() => assertEpistemicState({ claims: [claim], acceptedClaimIds: ["c"] }), /Accepted set/);
  assert.throws(() => assertEpistemicState({ claims: [], tasks: [{ id: "t", taskOutcome: "established" }] }), /Task outcome/);
  const execution: any = { executionStatus: "pending" }; transitionExecution(execution, "running"); transitionExecution(execution, "unknown");
  assert.throws(() => transitionExecution(execution, "succeeded"), /new identities/);
});
