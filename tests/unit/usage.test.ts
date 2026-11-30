import test from "node:test";
import assert from "node:assert/strict";
import { providerUsage } from "../../src/runtime/usage.js";
test("provider usage requires consistent complete counters; SDK zero placeholders are not actual zero billing", () => {
  for (const value of [null, {}, { input_tokens: -1 }, { input_tokens: 2, output_tokens: 3, total_tokens: 6 }, { input_tokens: 2, output_tokens: 3, total_tokens: 5 }]) assert.equal(providerUsage(value), null);
  const usage = providerUsage({ input_tokens: 10, output_tokens: 5, total_tokens: 15, input_tokens_details: { cached_tokens: 3 }, output_tokens_details: { reasoning_tokens: 2 } });
  assert.equal(usage?.tokens, 15); assert.equal(usage?.billedCostUsd, null); assert.equal(usage?.costEstimateUsd, null);
});
