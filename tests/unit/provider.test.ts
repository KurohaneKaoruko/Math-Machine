import test from "node:test";
import assert from "node:assert/strict";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { liveDriver } from "../../src/runtime/provider.js";
import { executeRole } from "../../src/agents/runner.js";

const model = openaiProvider().getModels()[0]!.id;
const config = { provider: "openai" as const, model, apiKeyEnv: "MM_TEST_KEY", maxOutputTokens: 128, timeoutMs: 500 };
test("missing credentials and unknown models fail before any request, without faux fallback", () => {
  assert.throws(() => liveDriver(config, {}), /Missing credential/);
  assert.throws(() => liveDriver({ ...config, model: "unknown-model" }, { MM_TEST_KEY: "canary" }), /Unknown configured/);
});
test("mock transport exercises actual OpenAI adapter and SDK retries remain disabled", async () => {
  let requests = 0;
  const driver = liveDriver(config, { MM_TEST_KEY: "mock-service-key" }, {
    fetch: async () => { requests++; return new Response(JSON.stringify({ error: { message: "simulated rejection", type: "invalid_request_error" } }), { status: 401, headers: { "content-type": "application/json" } }); },
  });
  await assert.rejects(executeRole({ role: "solver", taskId: "adapter-mock", systemPrompt: "Mock transport, not live validation", context: {}, driver }), /complete response/);
  assert.equal(requests, 1);
});
