import test from "node:test";
import assert from "node:assert/strict";
import { Agent, type AgentTool } from "@earendil-works/pi-agent-core";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { ChatSessionManager } from "../../src/web/chat.js";
import { scriptedDriver } from "../../src/agents/runner.js";
import { WorkbenchStore } from "../../src/storage/workbench-store.js";
import { ResearchPlanManager } from "../../src/research/orchestration.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("chat manager keeps a native Pi conversation and queues follow-up messages", async () => {
  const driver = scriptedDriver([
    fauxAssistantMessage([fauxToolCall("probe", { value: 2 })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxText("第一轮完成")]),
    fauxAssistantMessage([fauxText("第二轮完成")]),
  ], "chat-fixture");
  let toolCalls = 0;
  const probe: AgentTool<any> = {
    name: "probe", label: "probe", description: "fixture", parameters: { type: "object", properties: { value: { type: "integer" } }, required: ["value"], additionalProperties: false },
    async execute(_id, args) { toolCalls++; return { content: [{ type: "text", text: String(args.value + 1) }], details: { value: args.value + 1 } }; },
  };
  const manager = new ChatSessionManager({
    createAgent: (_config, tools) => new Agent({ initialState: { model: driver.model, systemPrompt: "fixture", tools: [...tools, probe] }, streamFn: driver.streamFn, steeringMode: "one-at-a-time", followUpMode: "one-at-a-time", transformContext: async messages => messages }),
  });
  const session = manager.create({ baseUrl: "http://127.0.0.1:1234/v1", model: "fixture", apiKey: "fixture-key", maxOutputTokens: 128 });
  const events: string[] = [];
  const first = await manager.prompt(session.sessionId, "先计算", new AbortController().signal, event => events.push(event.type));
  assert.equal(first.text, "第一轮完成");
  assert.equal(toolCalls, 1);
  assert.ok(events.includes("tool"));
  manager.followUp(session.sessionId, "继续解释");
  const second = await manager.continue(session.sessionId, new AbortController().signal, () => {});
  assert.equal(second.text, "第二轮完成");
  const state = manager.inspect(session.sessionId);
  assert.equal(state.messages.filter(message => message.role === "assistant").length, 2);
});

test("per-answer activity and all streamed text survive inspection, model switching and process recovery", async () => {
  const root = mkdtempSync(join(tmpdir(), "mm-chat-activity-")), store = new WorkbenchStore(root);
  const driver = scriptedDriver([
    fauxAssistantMessage([fauxText("先核对来源。"), fauxToolCall("activity_probe", {})], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxText("最终结果仍需证明。")]),
    fauxAssistantMessage([fauxToolCall("activity_probe", {})], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxText("主动继续已完成。")]),
  ], "chat-activity-fixture");
  const probe: AgentTool<any> = { name: "activity_probe", label: "activity_probe", description: "fixture", parameters: { type: "object", properties: {}, additionalProperties: false },
    async execute() { return { content: [{ type: "text", text: "fixture evidence" }], details: { status: "succeeded", evidenceId: "evidence-activity-fixture", verificationState: "computed" } }; },
  };
  const factory = (_config: unknown, tools: AgentTool<any>[]) => new Agent({ initialState: { model: driver.model, systemPrompt: "fixture", tools: [...tools, probe] }, streamFn: driver.streamFn });
  try {
    const manager = new ChatSessionManager({ store, createAgent: factory }), profile = manager.addProvider({ name: "Activity fixture", api: "openai-completions", baseUrl: "http://127.0.0.1:1234/v1", apiKey: "activity-secret-only-in-memory", models: ["model-a", "model-b"] });
    const session = manager.createFromProvider(profile.id, "model-a"), events: any[] = [];
    const result = await manager.prompt(session.sessionId, "检查工具来源", new AbortController().signal, event => events.push(event));
    const visible = events.filter(event => event.type === "token").map(event => event.text).join("");
    assert.equal(visible, "先核对来源。最终结果仍需证明。"); assert.equal(result.text, visible);
    const message = manager.inspect(session.sessionId).messages.at(-1)!;
    assert.equal(message.text, visible); assert.equal(message.activity?.length, 2);
    assert.ok(message.activity![0]!.callId); assert.equal(message.activity![0]!.callId, message.activity![1]!.callId);
    assert.equal(message.activity![1]!.evidenceId, "evidence-activity-fixture");
    manager.switchModel(session.sessionId, profile.id, "model-b");
    assert.deepEqual(manager.inspect(session.sessionId).messages.at(-1), message);
    manager.followUp(session.sessionId, "显式继续");
    await manager.continue(session.sessionId, new AbortController().signal, () => {});
    assert.equal(manager.inspect(session.sessionId).messages.at(-1)?.activity?.length, 2, "continue has the same persistence boundary as prompt");
    const recovered = new ChatSessionManager({ store, createAgent: factory }), before = store.verify().events;
    const state = recovered.inspect(session.sessionId);
    assert.equal(state.requiresConfig, true); assert.deepEqual(state.messages[1], message);
    assert.equal(store.verify().events, before, "reading recovered activity is read-only");
    assert.doesNotMatch(JSON.stringify(state), /activity-secret-only-in-memory/);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("stopping during a tool call preserves streamed text and marks the saved answer incomplete", async () => {
  const root = mkdtempSync(join(tmpdir(), "mm-chat-stopped-activity-")), store = new WorkbenchStore(root);
  const driver = scriptedDriver([fauxAssistantMessage([fauxText("已收到的片段。"), fauxToolCall("wait_probe", {})], { stopReason: "toolUse" })], "stopped-activity-fixture");
  let started!: () => void;
  const reachedTool = new Promise<void>(resolve => { started = resolve; });
  const probe: AgentTool<any> = { name: "wait_probe", label: "wait_probe", description: "fixture", parameters: { type: "object", properties: {}, additionalProperties: false },
    async execute(_id, _args, signal) {
      started();
      await new Promise<void>(resolve => { if (signal?.aborted) resolve(); else signal?.addEventListener("abort", () => resolve(), { once: true }); });
      throw new Error("fixture stopped");
    },
  };
  try {
    const manager = new ChatSessionManager({ store, createAgent: (_config, tools) => new Agent({ initialState: { model: driver.model, systemPrompt: "fixture", tools: [...tools, probe] }, streamFn: driver.streamFn }) });
    const session = manager.create({ baseUrl: "http://127.0.0.1:1234/v1", model: "fixture", apiKey: "fixture-key" });
    const pending = manager.prompt(session.sessionId, "等待我停止", new AbortController().signal, () => {});
    await reachedTool; assert.equal(manager.stop(session.sessionId).stopped, true);
    const result = await pending; assert.equal(result.stopped, true); assert.equal(result.text, "已收到的片段。");
    const message = manager.inspect(session.sessionId).messages.at(-1)!;
    assert.equal(message.text, result.text); assert.equal(message.incomplete, true); assert.ok(message.activity?.length);
    assert.deepEqual(new ChatSessionManager({ store }).inspect(session.sessionId).messages.at(-1), message);
    assert.equal(manager.inspect(session.sessionId).active, false);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("chat manager forwards cancellation to the native Agent", async () => {
  const driver = scriptedDriver([fauxAssistantMessage([fauxText("不会显示")])], "chat-cancel-fixture");
  const manager = new ChatSessionManager({ createAgent: (_config, tools) => new Agent({ initialState: { model: driver.model, systemPrompt: "fixture", tools }, streamFn: driver.streamFn }) });
  const session = manager.create({ baseUrl: "http://127.0.0.1:1234/v1", model: "fixture", apiKey: "fixture-key" });
  const controller = new AbortController();
  const pending = manager.prompt(session.sessionId, "取消这个请求", controller.signal, () => {});
  controller.abort();
  const result = await pending;
  assert.equal(result.stopped, true);
});

test("managed provider profiles survive restart without credentials and sessions can switch models with visible history", async () => {
  const root = mkdtempSync(join(tmpdir(), "mm-chat-model-switch-")), secret = "provider-secret-only-in-memory";
  try {
    const store = new WorkbenchStore(root), firstDriver = scriptedDriver([fauxAssistantMessage([fauxText("初始模型回答")])], "provider-first"), secondDriver = scriptedDriver([fauxAssistantMessage([fauxText("切换后继续回答")])], "provider-second");
    const firstManager = new ChatSessionManager({ store, createAgent: (_config, tools) => new Agent({ initialState: { model: firstDriver.model, systemPrompt: "fixture", tools }, streamFn: firstDriver.streamFn }) });
    const profile = firstManager.addProvider({ name: "本地服务", api: "openai-completions", baseUrl: "http://localhost:1234/v1", apiKey: secret, models: ["model-a", "model-b"], maxOutputTokens: 512 });
    assert.equal(profile.hasApiKey, true); assert.equal(JSON.stringify(profile).includes(secret), false);
    const reloadedManager = new ChatSessionManager({ store, createAgent: (_config, tools) => new Agent({ initialState: { model: firstDriver.model, systemPrompt: "fixture", tools }, streamFn: firstDriver.streamFn }) });
    const afterRestart = reloadedManager.listProviders()[0]!;
    assert.equal(afterRestart.name, "本地服务"); assert.deepEqual(afterRestart.models, ["model-a", "model-b"]); assert.equal(afterRestart.hasApiKey, false);
    assert.throws(() => reloadedManager.createFromProvider(profile.id, "model-a"), /重新配置 API Key/);
    const authorizedProfile = reloadedManager.updateProvider(profile.id, { apiKey: secret });
    assert.equal(authorizedProfile.hasApiKey, true);
    let agents = 0, switchedAgent: Agent | undefined;
    const manager = new ChatSessionManager({ store, createAgent: (_config, tools) => {
      const driver = agents++ === 0 ? firstDriver : secondDriver;
      const agent = new Agent({ initialState: { model: driver.model, systemPrompt: "fixture", tools }, streamFn: driver.streamFn });
      if (agents > 1) switchedAgent = agent;
      return agent;
    } });
    // A second manager shares the in-memory key only after it is explicitly supplied again.
    manager.updateProvider(profile.id, { apiKey: secret });
     const session = manager.createFromProvider(profile.id, "model-a");
     const memoryPlan = new ResearchPlanManager(store).create(store.getSession(session.sessionId)!.workspaceId, { goal: "模型切换后的可恢复计划", subproblems: [{ id: "a", goal: "核对来源", successCriteria: ["仍需审批"] }], successCriteria: ["不凭对话猜测研究状态"] });
    await manager.prompt(session.sessionId, "同一对话上下文", new AbortController().signal, () => {});
    const changed = manager.switchModel(session.sessionId, profile.id, "model-b");
    assert.equal(changed.model, "model-b");
    assert.ok(switchedAgent?.state.messages.some(message => message.role === "user" && (message as any).content === "同一对话上下文"));
     assert.ok(switchedAgent?.state.messages.some(message => message.role === "assistant" && (message as any).content.some((part: any) => part.type === "text" && part.text === "初始模型回答")));
     const index = await switchedAgent!.state.tools.find(tool => tool.name === "research_workspace_status")!.execute("recover-workspace", {});
     assert.equal((index.details as any).plans[0].id, memoryPlan.id); assert.equal((index.details as any).plans[0].requiresApproval, true);
    const answer = await manager.prompt(session.sessionId, "继续", new AbortController().signal, () => {});
    assert.equal(answer.text, "切换后继续回答");
     assert.equal(store.getSession(session.sessionId)?.model, "model-b");
     assert.equal(manager.list()[0]?.title, "同一对话上下文"); assert.equal(manager.list()[0]?.preview, "继续");
    assert.doesNotMatch(JSON.stringify(store.events()), new RegExp(secret));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("chat manager emits safe citation events from literature tool results", async () => {
  const driver = scriptedDriver([
    fauxAssistantMessage([fauxToolCall("literature_fetch", { stableId: "doi:example" })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxText("来源已保存")]),
  ], "citation-fixture");
  const literature: AgentTool<any> = {
    name: "literature_fetch", label: "literature_fetch", description: "fixture", parameters: { type: "object", properties: { stableId: { type: "string" } }, required: ["stableId"], additionalProperties: false },
    async execute() { return { content: [{ type: "text", text: "source" }], details: { status: "fetched", citationId: "citation-example", record: { title: "公开来源", url: "https://example.com/source" }, contentStatus: "fetched", contentUntrusted: true } }; },
  };
  const manager = new ChatSessionManager({ createAgent: (_config, tools) => new Agent({ initialState: { model: driver.model, systemPrompt: "fixture", tools: [...tools.filter(tool => tool.name !== "literature_fetch"), literature] }, streamFn: driver.streamFn }) });
  const session = manager.create({ baseUrl: "http://127.0.0.1:1234/v1", model: "fixture", apiKey: "fixture-key" }), events: any[] = [];
  await manager.prompt(session.sessionId, "获取来源", new AbortController().signal, event => events.push(event));
  const citation = events.find(event => event.type === "citation"); assert.equal(citation.citationId, "citation-example"); assert.equal(citation.contentUntrusted, true); assert.doesNotMatch(JSON.stringify(citation), /fixture-key|\/home\//);
});

test("unconfigured tools are explicitly unavailable in chat events rather than successful evidence", async () => {
  const driver = scriptedDriver([
    fauxAssistantMessage([fauxToolCall("literature_search", { query: "offline fixture" }), fauxToolCall("lean_check", {})], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxText("文献和 Lean 均未配置；没有获得可验证结果。")]),
  ], "unavailable-tools-fixture");
  const manager = new ChatSessionManager({ createAgent: (_config, tools) => new Agent({ initialState: { model: driver.model, systemPrompt: "fixture", tools }, streamFn: driver.streamFn }) });
  const session = manager.create({ baseUrl: "http://127.0.0.1:1234/v1", model: "fixture", apiKey: "fixture-key" }), events: any[] = [];
  await manager.prompt(session.sessionId, "检查已配置能力", new AbortController().signal, event => events.push(event));
  const completedTools = events.filter(event => event.type === "tool" && event.status !== "running");
  assert.equal(completedTools.length, 2);
  assert.ok(completedTools.every(event => event.verificationState === "unavailable" && !event.evidenceId));
});

test("chat manager restores persisted visible history only after credentials are supplied again", async () => {
  const root = mkdtempSync(join(tmpdir(), "mm-chat-restore-"));
  try {
    const store = new WorkbenchStore(root), driver = scriptedDriver([fauxAssistantMessage([fauxText("已保存")])], "restore-fixture");
    const first = new ChatSessionManager({ store, createAgent: (_config, tools) => new Agent({ initialState: { model: driver.model, systemPrompt: "fixture", tools }, streamFn: driver.streamFn }) });
    const created = first.create({ baseUrl: "http://127.0.0.1:1234/v1", model: "fixture", apiKey: "fixture-key" });
    await first.prompt(created.sessionId, "保存这个问题", new AbortController().signal, () => {});
    const second = new ChatSessionManager({ store, createAgent: (_config, tools) => new Agent({ initialState: { model: driver.model, systemPrompt: "fixture", tools }, streamFn: driver.streamFn }) });
    const persisted = second.inspect(created.sessionId);
    assert.equal(persisted.requiresConfig, true);
    assert.equal(persisted.messages.length, 2);
    const restored = second.restore(created.sessionId, { baseUrl: "http://127.0.0.1:1234/v1", model: "fixture", apiKey: "fixture-key" });
    assert.equal(restored.sessionId, created.sessionId);
    assert.equal(second.inspect(created.sessionId).requiresConfig, undefined);
    (second as any).sessions.get(created.sessionId).lastUsedAt = Date.now() - 4 * 60 * 60 * 1000 - 1;
    assert.equal(second.inspect(created.sessionId).requiresConfig, true);
    assert.equal(store.listMessages(created.sessionId).length, 2, "TTL expiry evicts credentials, not durable history");
    store.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("restoring a process-interrupted session pauses its research plan without auto-resuming it", () => {
  const root = mkdtempSync(join(tmpdir(), "mm-chat-plan-recovery-"));
  try {
    const store = new WorkbenchStore(root), driver = scriptedDriver([], "plan-recovery-fixture");
    const first = new ChatSessionManager({ store, createAgent: (_config, tools) => new Agent({ initialState: { model: driver.model, systemPrompt: "fixture", tools }, streamFn: driver.streamFn }) });
    const created = first.create({ baseUrl: "http://127.0.0.1:1234/v1", model: "fixture", apiKey: "fixture-key" });
    const plans = new ResearchPlanManager(store);
    const plan = plans.create(store.getSession(created.sessionId)!.workspaceId, { goal: "进程恢复", subproblems: [{ id: "task", goal: "未完成任务", successCriteria: ["显式继续"] }], successCriteria: ["不自动执行"] });
    plans.approve(plan.id, 1); plans.setStatus(plan.id, "running"); store.setSessionActive(created.sessionId, true);
    const second = new ChatSessionManager({ store, createAgent: (_config, tools) => new Agent({ initialState: { model: driver.model, systemPrompt: "fixture", tools }, streamFn: driver.streamFn }) });
    second.restore(created.sessionId, { baseUrl: "http://127.0.0.1:1234/v1", model: "fixture", apiKey: "fixture-key" });
    assert.equal(plans.status(plan.id).status, "paused");
    assert.equal(store.getSession(created.sessionId)!.active, false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("chat manager rejects concurrent prompts and expires idle sessions", async () => {
  const driver = scriptedDriver([fauxAssistantMessage([fauxText("done")])], "concurrency-fixture");
  const manager = new ChatSessionManager({ createAgent: (_config, tools) => new Agent({ initialState: { model: driver.model, systemPrompt: "fixture", tools }, streamFn: driver.streamFn }) });
  const session = manager.create({ baseUrl: "http://127.0.0.1:1234/v1", model: "fixture", apiKey: "fixture-key" });
  let release!: () => void;
  const agent = (manager as any).sessions.get(session.sessionId).agent as Agent;
  agent.prompt = async () => new Promise<void>(resolve => { release = resolve; });
  const pending = manager.prompt(session.sessionId, "first", new AbortController().signal, () => {});
  await assert.rejects(manager.prompt(session.sessionId, "second", new AbortController().signal, () => {}), /正在生成/);
  release(); await pending;
  (manager as any).sessions.get(session.sessionId).lastUsedAt = Date.now() - 4 * 60 * 60 * 1000 - 1;
  await assert.rejects(manager.prompt(session.sessionId, "expired", new AbortController().signal, () => {}), /已过期/);
});

test("chat workbench wires plan approval, bounded delegation, summaries and documents into the native tool loop", async () => {
  const root = mkdtempSync(join(tmpdir(), "mm-chat-research-tools-")), store = new WorkbenchStore(root);
  try {
    let factoryCalls = 0; let mainTools: AgentTool<any>[] = [], otherTools: AgentTool<any>[] = [];
    const manager = new ChatSessionManager({
      store,
      createAgent: (config, tools) => {
        if (factoryCalls === 0) mainTools = tools; else if (factoryCalls === 1) otherTools = tools;
        const driver = factoryCalls++ < 2 ? scriptedDriver([], "research-main") : scriptedDriver([fauxAssistantMessage([fauxText(`子任务 ${factoryCalls} 已完成`)])], `research-child-${factoryCalls}`);
        return new Agent({ initialState: { model: driver.model, systemPrompt: config.systemPrompt ?? "fixture", tools }, streamFn: driver.streamFn });
      },
    });
    const session = manager.create({ baseUrl: "http://127.0.0.1:1234/v1", model: "fixture", apiKey: "fixture-key" });
    const otherSession = manager.create({ baseUrl: "http://127.0.0.1:1234/v1", model: "fixture", apiKey: "fixture-key" });
    const tool = (name: string) => mainTools.find(candidate => candidate.name === name)!;
    const created = await tool("research_plan_create").execute("create", { goal: "验证工具接线", subproblems: [{ id: "a", goal: "方向 A", successCriteria: ["A"], allowedTools: ["math_calculate"] }, { id: "b", goal: "方向 B", successCriteria: ["B"], allowedTools: ["math_calculate"] }], successCriteria: ["保留来源"], budget: { maxTasks: 2, maxConcurrent: 2, maxTurnsPerTask: 2, maxTimeMs: 60_000 } });
    const planId = (created.details as any).plan.id;
    assert.deepEqual(manager.listPlans(otherSession.sessionId), []);
    const crossSessionRead = await otherTools.find(candidate => candidate.name === "research_plan_status")!.execute("cross-session", { planId });
    assert.equal(crossSessionRead.isError, true);
    assert.ok(!mainTools.some(tool => tool.name === "research_plan_approve"));
    const rejected = await tool("research_delegate").execute("unapproved", { planId }); assert.equal(rejected.isError, true);
    manager.approvePlan(session.sessionId, planId, 1);
    const delegated = await tool("research_delegate").execute("delegate", { planId });
    assert.equal((delegated.details as any).status, "completed"); assert.equal((delegated.details as any).tasks.filter((task: any) => task.status === "succeeded").length, 2);
    const summary = await tool("research_summary").execute("summary", { planId }); assert.equal((summary.details as any).summary.findings.length, 2);
    const document = await tool("research_document_create").execute("document", { title: "接线验证", body: "子任务结果" }); assert.equal((document.details as any).status, "created");
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});
