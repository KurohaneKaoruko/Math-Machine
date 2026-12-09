import test from "node:test";
import assert from "node:assert/strict";
import { Agent, type AgentTool } from "@earendil-works/pi-agent-core";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { scriptedDriver } from "../../src/agents/runner.js";
import { ChatSessionManager } from "../../src/web/chat.js";
import { createWebServer } from "../../src/web/server.js";
import { WorkbenchStore } from "../../src/storage/workbench-store.js";

test("chat plan review APIs are session-scoped and require explicit user approval", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mm-chat-plans-http-")), store = new WorkbenchStore(join(root, "store"));
  const driver = scriptedDriver([], "plan-http-fixture"), managers = new ChatSessionManager({
    store,
    createAgent: (_config, tools) => new Agent({ initialState: { model: driver.model, systemPrompt: "fixture", tools }, streamFn: driver.streamFn }),
  });
  const server = createWebServer({ host: "127.0.0.1", port: 0, dataRoot: join(root, "web"), chatSessions: managers });
  try {
    const address = await server.listen(), base = `http://${address.host}:${address.port}`;
    const config = { baseUrl: "http://127.0.0.1:1234/v1", model: "fixture", apiKey: "fixture-api-key" };
    const first = managers.create(config), second = managers.create(config);
    const tools = (managers as any).sessions.get(first.sessionId).agent.state.tools as AgentTool<any>[];
    const created = await tools.find(tool => tool.name === "research_plan_create")!.execute("create", { goal: "HTTP 审批流程", subproblems: [{ id: "proof", goal: "检查定义", successCriteria: ["记录条件"] }], successCriteria: ["不自动批准"] });
    const planId = (created.details as any).plan.id;
    const firstPlans = await fetch(`${base}/api/chat/sessions/${first.sessionId}/plans`); assert.equal(firstPlans.status, 200);
    assert.equal((await firstPlans.json() as any).plans[0].status, "draft");
    const secondPlans = await fetch(`${base}/api/chat/sessions/${second.sessionId}/plans`); assert.deepEqual((await secondPlans.json() as any).plans, []);
    const statusResponse = await fetch(`${base}/api/chat/sessions/${first.sessionId}/workspace`); assert.equal(statusResponse.status, 200);
    const status = await statusResponse.json() as any;
    assert.equal(status.contentUntrusted, true); assert.equal(status.plans[0].id, planId); assert.equal(status.plans[0].requiresApproval, true);
    assert.equal(status.plans[0].taskCounts.succeeded, 0);
    const otherStatus = await fetch(`${base}/api/chat/sessions/${second.sessionId}/workspace`);
    assert.deepEqual((await otherStatus.json() as any).plans, []);
    const stateTool = tools.find(tool => tool.name === "research_workspace_status")!;
    assert.ok(stateTool); const toolStatus = await stateTool.execute("status", {});
    assert.equal((toolStatus.details as any).plans[0].id, planId);
    assert.doesNotMatch(JSON.stringify(toolStatus), /fixture-api-key/);
    const crossSession = await fetch(`${base}/api/chat/sessions/${second.sessionId}/plans/${planId}/approve`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedVersion: 1 }) });
    assert.equal(crossSession.status, 400);
    const approved = await fetch(`${base}/api/chat/sessions/${first.sessionId}/plans/${planId}/approve`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedVersion: 1 }) });
    assert.equal(approved.status, 200); assert.equal((await approved.json() as any).status, "approved");
    const cancelled = await fetch(`${base}/api/chat/sessions/${first.sessionId}/plans/${planId}/cancel`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ reason: "test" }) });
    assert.equal(cancelled.status, 200); assert.equal((await cancelled.json() as any).status, "cancelled");
  } finally { await server.close(); store.close(); rmSync(root, { recursive: true, force: true }); }
});
