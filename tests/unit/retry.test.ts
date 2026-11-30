import test from "node:test";
import assert from "node:assert/strict";
import { retryable } from "../../src/runtime/retry.js";
test("only transient transport failures retry; permissions, bad config and mathematical negatives do not", () => {
  for (const status of [401, 403, 400]) assert.equal(retryable(status, "failed"), false);
  for (const status of [429, 503]) assert.equal(retryable(status, "failed"), true);
  for (const message of ["configuration error", "permission denied", "counterexample", "invalid output", "budget_exhausted"]) assert.equal(retryable(null, message), false);
  assert.equal(retryable(null, "stream ended without a stop reason"), true);
});
