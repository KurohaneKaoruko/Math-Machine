import assert from "node:assert/strict";
import test from "node:test";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { liveDriver } from "../../src/runtime/provider.js";
import { scriptedDriver } from "../../src/agents/runner.js";
import { parseConfig } from "../../src/runtime/config.js";
import { resolveExecutionPolicy } from "../../src/research/policy.js";
import { researchRequestBounds, validateResearchSpend } from "../../src/research/spend.js";

const model = openaiProvider().getModels().find(model => model.api === "openai-responses")!;
function fixture() {
  let requests = 0;
  const provider = { mode: "live", provider: "openai", model: model.id, apiKeyEnv: "MM_TEST_ONLY", maxOutputTokens: 32, timeoutMs: 1000 } as const;
  const policy = resolveExecutionPolicy(parseConfig({ schemaVersion: 1, runRoot: "runs", provider }), "research");
  const driver = liveDriver(provider, { MM_TEST_ONLY: "test-only-not-real" }, { fetch: async () => { requests++; throw new Error("No external request permitted"); } });
  const payload = { model: model.id, max_output_tokens: 32, input: [] };
  return { policy, driver, payload, requests: () => requests };
}
const pricing = () => ({ provider: "openai" as const, model: model.id, source: "测试保守费率，不代表真实账单", checkedAt: new Date(Date.now() - 1000).toISOString(), validUntil: new Date(Date.now() + 60000).toISOString(), input: 1, cacheRead: 1, cacheWrite: 1, output: 2, reasoning: 2 });
test("live continuous selection is not unlimited spending consent and cannot fall back to Mock", () => {
  const f = fixture(); assert.throws(() => validateResearchSpend(f.policy, f.driver), /requires a finite/);
  f.policy.budget.branch.costUsd = 1; assert.throws(() => validateResearchSpend(f.policy, f.driver), /requires a finite/);
  assert.throws(() => validateResearchSpend(f.policy, scriptedDriver([], "offline")), /origin mismatch/);
  assert.equal(f.requests(), 0);
});
test("missing, expired, incomplete or mismatched attested rates reject before paid requests", () => {
  const f = fixture(); f.policy.budget.global.costUsd = 1;
  assert.throws(() => researchRequestBounds(f.policy, f.driver, f.payload), /pricing/);
  for (const patch of [{ validUntil: new Date(Date.now() - 1).toISOString() }, { checkedAt: new Date(Date.now() + 60000).toISOString() }, { model: "other-model" }, { reasoning: undefined }, { input: -1 }, { source: "" }]) {
    f.policy.pricing = { ...pricing(), ...patch } as any;
    assert.throws(() => researchRequestBounds(f.policy, f.driver, f.payload));
  }
  assert.equal(f.requests(), 0);
});
test("even explicit unlimited spend retains finite output and complete payload boundaries", () => {
  const f = fixture(); f.policy.allowUnboundedSpend = true;
  assert.equal(researchRequestBounds(f.policy, f.driver, f.payload).costUpper, null);
  for (const patch of [{ max_output_tokens: null }, { previous_response_id: "hidden" }, { tools: [{ type: "web_search" }] }, { input: "x".repeat(model.contextWindow) }]) assert.throws(() => researchRequestBounds(f.policy, f.driver, { ...f.payload, ...patch }));
  f.policy.budget.global.costUsd = 1; assert.throws(() => researchRequestBounds(f.policy, f.driver, f.payload), /pricing/);
  f.policy.pricing = pricing(); assert.ok(researchRequestBounds(f.policy, f.driver, f.payload).costUpper! > 0);
  assert.equal(f.requests(), 0);
});
test("Mock pricing is zero while its model requests remain explicit", () => {
  const policy = resolveExecutionPolicy(parseConfig({ schemaVersion: 1, runRoot: "runs", provider: { mode: "mock" } }), "research");
  const bound = researchRequestBounds(policy, scriptedDriver([], "offline"), { messages: ["public"] });
  assert.equal(bound.costUpper, 0); assert.ok(bound.payloadBytes > 0); assert.equal(policy.allowUnboundedSpend, false);
});
