import test from "node:test";
import assert from "node:assert/strict";
import { fauxAssistantMessage, fauxText, fauxToolCall, createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { executeRole, scriptedDriver } from "../../src/agents/runner.js";
import { errorStream } from "../../src/runtime/error-stream.js";

test("length-truncated tool call is never executed; errors and pending responses are not candidates", async () => {
  for (const reason of ["length", "error", "aborted", "pending"] as const) {
    let calls = 0;
    await assert.rejects(executeRole({ role: "solver", taskId: reason, systemPrompt: "Test", context: {},
      driver: scriptedDriver([fauxAssistantMessage([fauxToolCall("probe", {})], { stopReason: reason })], `error-${reason}`),
      tools: [{ name: "probe", label: "probe", description: "probe", parameters: { type: "object", properties: {} }, async execute() { calls++; return { content: [], details: {} }; } }],
    }));
    assert.equal(calls, 0);
  }
});
test("structured output repair is bounded and validates unknown fields", async () => {
  const make = (responses: string[]) => executeRole({ role: "solver", taskId: "repair", systemPrompt: "Test", context: {}, maxOutputRepairs: 1,
    outputSchema: { type: "object", properties: { answer: { type: "integer" } }, required: ["answer"], additionalProperties: false },
    driver: scriptedDriver(responses.map(t => fauxAssistantMessage([fauxText(t)])), "repair-test"),
  });
  const good = await make(['{"answer":42,"formal":true}', '{"answer":42}']);
  assert.deepEqual(good.output, { answer: 42 }); assert.equal(good.turns, 2);
  await assert.rejects(make(["{", "{"]), /Invalid structured/);
});
test("rejected transport becomes an SDK error stream and cannot submit output", async () => {
  const driver = scriptedDriver([], "stream-rejection");
  driver.streamFn = async () => { throw new Error("disconnected"); };
  await assert.rejects(executeRole({ role: "solver", taskId: "disconnected", systemPrompt: "Test", context: {}, driver }), /complete response/);
});
test("abort reaches the provider and waits for Pi to become idle", async () => {
  const controller = new AbortController();
  let aborted = false;
  const driver = scriptedDriver([], "abort-probe");
  driver.streamFn = (model, _context, opts) => {
    const stream = createAssistantMessageEventStream();
    const stop = async () => {
      aborted = true;
      for await (const event of errorStream(model, "cancelled", true)) stream.push(event);
      stream.end();
    };
    opts!.signal!.addEventListener("abort", () => { void stop(); }, { once: true });
    setImmediate(() => controller.abort());
    return stream;
  };
  await assert.rejects(executeRole({ role: "solver", taskId: "cancel", systemPrompt: "Test", context: {}, driver, signal: controller.signal }));
  assert.equal(aborted, true);
});
