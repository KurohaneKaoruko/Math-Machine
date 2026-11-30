import assert from "node:assert/strict";
import test from "node:test";
import { preflightLiveResearch } from "../../src/evaluation/live-research.js";
import { defaultBudget } from "../../src/runtime/budget.js";

test("continuous live acceptance cannot infer paid authorization from credentials, continuous mode or an unrelated live opt-in", () => {
  for (const env of [{}, { MATH_MACHINE_LIVE: "1" }, { MATH_MACHINE_LIVE_RESEARCH: "1" }]) { const result = preflightLiveResearch(undefined, env); assert.equal(result.status, "blocked"); assert.ok("actualProviderRequests" in result && result.actualProviderRequests === 0); }
  const env = { MATH_MACHINE_LIVE: "1", MATH_MACHINE_LIVE_RESEARCH: "1", SYNTHETIC_KEY: "not-a-real-key" };
  const config = { schemaVersion: 1, runRoot: "runs", provider: { mode: "live", provider: "openai", model: "gpt-5-mini", apiKeyEnv: "SYNTHETIC_KEY", maxOutputTokens: 64, timeoutMs: 1000 }, execution: { mode: "continuous", allowUnboundedSpend: true }, activeTimeLimitMs: 10000 };
  const noBudget = preflightLiveResearch(config, env); assert.equal(noBudget.status, "blocked"); assert.ok("actualProviderRequests" in noBudget && noBudget.actualProviderRequests === 0);
  const budget = defaultBudget(); budget.global.costUsd = 1;
  const noKey = preflightLiveResearch({ ...config, budget }, { ...env, SYNTHETIC_KEY: "" }); assert.equal(noKey.status, "blocked");
  assert.throws(() => preflightLiveResearch({ ...config, budget }, env), /pricing|price|价格/i);
});
