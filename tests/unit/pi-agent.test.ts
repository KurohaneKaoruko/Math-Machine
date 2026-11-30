import assert from "node:assert/strict";
import test from "node:test";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { executeRole, scriptedDriver } from "../../src/agents/runner.js";

test("real Pi performs two turns, a native tool call and awaited final subscription", async () => {
  let calls = 0, settled = false;
  const result = await executeRole({
    role: "solver", taskId: "t1", systemPrompt: "SDK integration probe, not a live model.", context: { secretLabel: "solver-a" },
    driver: scriptedDriver([
      fauxAssistantMessage([fauxToolCall("probe", { n: 41 })], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxText('{"answer":42}')]),
    ], "test-role-a"),
    tools: [{ name: "probe", label: "Probe", description: "In-memory test tool", parameters: { type: "object", properties: { n: { type: "integer" } }, required: ["n"], additionalProperties: false }, async execute(_id, args) { calls++; return { content: [{ type: "text", text: String(args.n + 1) }], details: {} }; } }],
    async onEvent(event) { if (event.type === "agent_end") { await new Promise(resolve => setImmediate(resolve)); settled = true; } },
  });
  assert.equal(calls, 1); assert.equal(result.turns, 2); assert.equal(settled, true);
  assert.deepEqual(result.output, { answer: 42 });
  assert.equal(result.events[0], "agent_start"); assert.equal(result.events.at(-1), "agent_end");
  assert.ok(result.events.includes("tool_execution_end")); assert.equal(result.origin, "mock");
});

test("concurrent real Pi agents have independent queues and histories", async () => {
  const results = await Promise.all(["solver-private", "review-original"].map(label => executeRole({
    role: label.startsWith("solver") ? "solver" : "verifier", taskId: label, context: { label }, systemPrompt: label,
    driver: scriptedDriver([fauxAssistantMessage([fauxText(JSON.stringify({ label }))])], label),
  })));
  for (let i = 0; i < results.length; i++) {
    assert.ok(JSON.stringify(results[i]!.transcript).includes(results[i]!.taskId));
    assert.ok(!JSON.stringify(results[i]!.transcript).includes(results[1 - i]!.taskId));
  }
});
