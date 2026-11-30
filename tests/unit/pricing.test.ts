import test from "node:test";
import assert from "node:assert/strict";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { requestBounds, type PricingPolicy } from "../../src/runtime/pricing.js";
const model = openaiProvider().getModels().find(m => m.api === "openai-responses")!;
const rates: PricingPolicy = { provider: "openai", model: model.id, source: "test fixture only; not a public quote", checkedAt: "2026-01-01", validUntil: "2099-01-01", input: 1, cacheRead: 2, cacheWrite: 3, output: 4, reasoning: 5 };
test("full serialized tool schemas, cache and reasoning ceilings participate in cost preflight", () => {
  const payload = { model: model.id, max_output_tokens: 100, tools: [{ type: "function", name: "test", parameters: { description: "完整 schema" } }] };
  const bound = requestBounds(payload, model, 100, rates);
  assert.equal(bound.costUpper, (model.contextWindow * 3 + 100 * 5) / 1e6);
  assert.ok(bound.payloadBytes > 100);
  assert.throws(() => requestBounds({ ...payload, tools: [{ type: "function", name: "huge", parameters: { description: "x".repeat(model.contextWindow) } }] }, model, 100, rates), /complete payload/);
  assert.throws(() => requestBounds(payload, model, 100, { ...rates, cacheWrite: undefined } as any), /missing rate/);
  assert.throws(() => requestBounds(payload, model, 100, { ...rates, validUntil: "2020-01-01" }), /expired/);
  assert.throws(() => requestBounds({ ...payload, tools: [{ type: "web_search" }] }, model, 100, rates), /external tools/);
});
