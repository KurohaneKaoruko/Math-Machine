import test from "node:test";
import assert from "node:assert/strict";
import { Agent, type AgentMessage, type AgentTool } from "@earendil-works/pi-agent-core";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { scriptedDriver } from "../../src/agents/runner.js";
import { boundWorkbenchAgent, compactWorkbenchContext } from "../../src/agents/workbench-runtime.js";

test("context compaction drops only old exchanges and retains the complete current question", () => {
  const messages = [
    { role: "system", content: "system", timestamp: 1 },
    { role: "user", content: "OLD_PRIVATE_CONTEXT_".repeat(100), timestamp: 2 },
    { role: "assistant", content: [{ type: "text", text: "old answer" }], timestamp: 3 },
    { role: "user", content: "CURRENT_MATH_QUESTION", timestamp: 4 },
  ] as unknown as AgentMessage[];
  const compacted = compactWorkbenchContext(messages, 512);
  assert.ok(JSON.stringify(compacted).includes("CURRENT_MATH_QUESTION"));
  assert.ok(JSON.stringify(compacted).includes("上下文容量提示"));
  assert.ok(!JSON.stringify(compacted).includes("OLD_PRIVATE_CONTEXT"));
  assert.throws(() => compactWorkbenchContext([{ role: "user", content: "x".repeat(2000), timestamp: 1 } as unknown as AgentMessage], 128), /当前数学输入/);
});

test("Pi Agent request budgets stop an autonomous tool cycle without another provider request", async () => {
  const driver = scriptedDriver([
    fauxAssistantMessage([fauxToolCall("budget_probe", { value: 2 })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxText("should not be requested")]),
  ], "bounded-agent-runtime");
  let executions = 0;
  const probe: AgentTool<any> = {
    name: "budget_probe", label: "budget_probe", description: "fixture", parameters: { type: "object", properties: { value: { type: "integer" } }, required: ["value"], additionalProperties: false },
    async execute() { executions++; return { content: [{ type: "text", text: "done" }], details: null }; },
  };
  const agent = new Agent({ initialState: { model: driver.model, systemPrompt: "fixture", tools: [probe] }, streamFn: driver.streamFn });
  const usage = boundWorkbenchAgent(agent, { maxRequests: 1, maxToolCalls: 8, maxTimeMs: 5000, maxContextBytes: 16 * 1024 });
  await agent.prompt("run one tool");
  assert.equal(executions, 1);
  assert.equal(usage.requests, 1);
  assert.equal(usage.toolCalls, 1);
  assert.equal(usage.stopReason, "Agent 模型请求预算耗尽");
});

for (const failure of ["throw", "failed", "unavailable", "hook"] as const) {
  test(`repeated ${failure} tool calls are blocked without preventing changed arguments or the next run`, async () => {
    const call = (args = { value: 1, other: 2 }) => fauxAssistantMessage([fauxToolCall("retry_probe", args)], { stopReason: "toolUse" });
    const driver = scriptedDriver([
      call(), call({ other: 2, value: 1 }), call(), call({ value: 3, other: 2 }), fauxAssistantMessage([fauxText("已换参数")]),
      call(), fauxAssistantMessage([fauxText("用户主动开始下一轮")]),
    ], `retry-${failure}-fixture`);
    let executions = 0;
    const tool: AgentTool<any> = {
      name: "retry_probe", label: "retry_probe", description: "fixture", parameters: { type: "object", properties: { value: { type: "integer" }, other: { type: "integer" } }, required: ["value", "other"], additionalProperties: false },
      async execute() {
        executions++;
        if (failure === "throw") throw new Error("fixture unavailable");
        return { content: [{ type: "text", text: "fixture failure" }], details: { status: failure } };
      },
    };
    const agent = new Agent({ initialState: { model: driver.model, systemPrompt: "fixture", tools: [tool] }, streamFn: driver.streamFn,
      ...(failure === "hook" ? { afterToolCall: async () => { throw new Error("fixture hook failed"); } } : {}),
    });
    const usage = boundWorkbenchAgent(agent, { maxRequests: 8, maxToolCalls: 8, maxTimeMs: 5000 });
    await agent.prompt("按错误修正参数，不要机械重试");
    assert.equal(executions, 3, "the third identical attempt never executes, but changed arguments do");
    assert.equal(usage.toolCalls, 3);
    assert.equal(usage.stopReason, null, "the model can explain the failure or change its method");
    assert.match(JSON.stringify(agent.state.messages), /相同参数已连续失败两次/);
    const blocked = agent.state.messages.filter(message => message.role === "toolResult").at(2) as any;
    assert.equal(blocked.isError, true);
    await agent.prompt("我补好了条件，显式开始新一轮");
    assert.equal(executions, 4, "failure fingerprints reset only when a new run starts");
    assert.equal(usage.toolCalls, 1);
  });
}

test("a successful identical call clears its failure fingerprint and existing hooks still apply", async () => {
  const call = () => fauxAssistantMessage([fauxToolCall("hook_probe", {})], { stopReason: "toolUse" });
  const driver = scriptedDriver([call(), call(), call(), call(), call(), call(), call(), fauxAssistantMessage([fauxText("停止重复")])], "retry-success-reset");
  let executions = 0, beforeCalls = 0, afterCalls = 0;
  const tool: AgentTool<any> = {
    name: "hook_probe", label: "hook_probe", description: "fixture", parameters: { type: "object", properties: {}, additionalProperties: false },
    async execute() { executions++; return { content: [{ type: "text", text: "fixture" }], details: {} }; },
  };
  const agent = new Agent({ initialState: { model: driver.model, systemPrompt: "fixture", tools: [tool] }, streamFn: driver.streamFn,
    beforeToolCall: async () => { beforeCalls++; },
    afterToolCall: async () => { afterCalls++; return { isError: ![2, 4].includes(afterCalls) }; },
  });
  boundWorkbenchAgent(agent, { maxRequests: 10 });
  await agent.prompt("保留已有 hooks，并仅在同一调用连续失败后阻止");
  assert.equal(beforeCalls, 7); assert.equal(afterCalls, 6); assert.equal(executions, 6);
  assert.equal((agent.state.messages.filter(message => message.role === "toolResult").at(-1) as any).isError, true);
});
