import test from "node:test";
import assert from "node:assert/strict";
import { Agent } from "@earendil-works/pi-agent-core";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { errorStream } from "../../src/runtime/error-stream.js";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { scriptedDriver } from "../../src/agents/runner.js";
import { WorkbenchStore } from "../../src/storage/workbench-store.js";
import { ResearchPlanManager } from "../../src/research/orchestration.js";
import { ResearchDelegator } from "../../src/research/delegation.js";

test("delegated agents receive isolated task contexts and cannot recursively delegate", async () => {
  const root = mkdtempSync(join(tmpdir(), "mm-delegate-")), store = new WorkbenchStore(root);
  try {
    const workspace = store.createWorkspace({ title: "委派测试", goal: "独立探索" }), plans = new ResearchPlanManager(store), plan = plans.create(workspace.id, { goal: "测试", subproblems: [{ id: "a", goal: "方向 A", successCriteria: ["A"] }, { id: "b", goal: "方向 B", successCriteria: ["B"] }], successCriteria: ["保留来源"], budget: { maxTasks: 2, maxConcurrent: 2, maxTurnsPerTask: 4, maxTimeMs: 60_000 } });
    plans.approve(plan.id, 1); const prompts: string[] = [], drivers = [scriptedDriver([fauxAssistantMessage([fauxText("结论 A")])], "child-a"), scriptedDriver([fauxAssistantMessage([fauxText("结论 B")])], "child-b")]; let index = 0;
    const result = await new ResearchDelegator(store, plans, { create({ task, tools, systemPrompt }) { prompts.push(`${task.goal}|${systemPrompt}`); return new Agent({ initialState: { model: drivers[index]!.model, systemPrompt, tools }, streamFn: drivers[index++]!.streamFn }); } }, ids => { assert.ok(!ids.includes("research_delegate")); return []; }).run(plan.id);
    assert.equal(result.tasks.filter(task => task.status === "succeeded").length, 2); assert.equal(plans.status(plan.id).status, "completed"); assert.match(prompts[0]!, /方向/); assert.notEqual(prompts[0], prompts[1]); assert.ok(store.listTasks(workspace.id, plan.id).every(task => task.allowedTools.includes("research_delegate") === false));
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("active delegation cancellation aborts child agents and persists one terminal task per subproblem", async () => {
  const root = mkdtempSync(join(tmpdir(), "mm-delegate-cancel-")), store = new WorkbenchStore(root);
  try {
    const workspace = store.createWorkspace({ title: "取消测试", goal: "停止委派" }), plans = new ResearchPlanManager(store);
    const plan = plans.create(workspace.id, { goal: "取消委派", subproblems: [{ id: "long", goal: "耗时探索", successCriteria: ["终止"] }], successCriteria: ["保存取消状态"], budget: { maxTasks: 1, maxConcurrent: 1, maxTurnsPerTask: 2, maxTimeMs: 60_000 } });
    plans.approve(plan.id, 1);
    let started!: () => void; const didStart = new Promise<void>(resolve => { started = resolve; }); let aborted = false;
    const delegator = new ResearchDelegator(store, plans, { create: () => {
      const driver = scriptedDriver([], "cancel-child"), agent = new Agent({ initialState: { model: driver.model, systemPrompt: "fixture", tools: [] }, streamFn: driver.streamFn });
      agent.prompt = async () => new Promise<void>(resolve => { agent.abort = () => { aborted = true; resolve(); }; started(); });
      return agent;
    } }, () => []);
    const running = delegator.run(plan.id);
    await didStart; delegator.cancel(plan.id); plans.cancel(plan.id, "用户取消");
    const result = await running;
    assert.equal(aborted, true); assert.equal(result.tasks.length, 1); assert.equal(result.tasks[0]!.status, "cancelled"); assert.equal(plans.status(plan.id).status, "cancelled");
    assert.equal(store.listTasks(workspace.id, plan.id).length, 1);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("delegation rejects recursive tool permission before creating tasks", async () => {
  const root = mkdtempSync(join(tmpdir(), "mm-delegate-reject-")), store = new WorkbenchStore(root);
  try {
    const workspace = store.createWorkspace({ title: "递归测试", goal: "禁止递归" }), plans = new ResearchPlanManager(store), plan = plans.create(workspace.id, { goal: "测试", subproblems: [{ id: "nested", goal: "递归", allowedTools: ["research_delegate"], successCriteria: ["never"] }], successCriteria: ["never"] }); plans.approve(plan.id, 1);
    await assert.rejects(() => new ResearchDelegator(store, plans, { create: () => { throw new Error("must not run"); } }, () => []).run(plan.id), /递归/); assert.equal(store.listTasks(workspace.id, plan.id).length, 0);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("a task persisted as running after interruption is marked unavailable instead of silently replayed", async () => {
  const root = mkdtempSync(join(tmpdir(), "mm-delegate-replay-")), store = new WorkbenchStore(root);
  try {
    const workspace = store.createWorkspace({ title: "重放保护", goal: "不可重放" }), plans = new ResearchPlanManager(store);
    const plan = plans.create(workspace.id, { goal: "中断恢复", subproblems: [{ id: "a", goal: "已提交调用", successCriteria: ["不重放"] }], successCriteria: ["保留边界"], budget: { maxTasks: 1, maxConcurrent: 1, maxTurnsPerTask: 2, maxTimeMs: 10_000 } });
    plans.approve(plan.id, 1);
    store.saveTask({ schemaVersion: 1, id: "task-interrupted-a", workspaceId: workspace.id, planId: plan.id, parentTaskId: null, subproblemId: "a", goal: "已提交调用", role: "explorer", dependsOn: [], allowedTools: [], status: "running", depth: 0, createdAt: "now", updatedAt: "now", output: null, evidenceIds: [], activeTimeMs: 12 }, "task_started");
    let factoryCalled = false;
    const result = await new ResearchDelegator(store, plans, { create: () => { factoryCalled = true; throw new Error("must not replay"); } }, () => []).run(plan.id);
    assert.equal(factoryCalled, false); assert.equal(result.tasks[0]!.status, "unavailable"); assert.equal(plans.status(plan.id).status, "paused");
    assert.match(JSON.stringify(result.tasks[0]!.output), /未自动重放/);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("after cancellation only unstarted pending tasks resume, and only after a fresh user approval", async () => {
  const root = mkdtempSync(join(tmpdir(), "mm-delegate-resume-pending-")), store = new WorkbenchStore(root);
  try {
    const workspace = store.createWorkspace({ title: "安全恢复", goal: "仅继续未启动任务" }), plans = new ResearchPlanManager(store);
    const plan = plans.create(workspace.id, { goal: "两项研究", subproblems: [{ id: "first", goal: "活动任务", successCriteria: ["可取消"] }, { id: "second", goal: "未启动任务", successCriteria: ["可继续"] }], successCriteria: ["保护不重放"], budget: { maxTasks: 2, maxConcurrent: 1, maxTurnsPerTask: 2, maxTimeMs: 60_000 } });
    plans.approve(plan.id, 1);
    let started!: () => void; const didStart = new Promise<void>(resolve => { started = resolve; }); let factoryCalls = 0;
    const delegator = new ResearchDelegator(store, plans, { create: () => {
      const driver = scriptedDriver([fauxAssistantMessage([fauxText("第二项安全恢复")])], `resume-child-${factoryCalls++}`);
      const agent = new Agent({ initialState: { model: driver.model, systemPrompt: "fixture", tools: [] }, streamFn: driver.streamFn });
      if (factoryCalls === 1) {
        agent.prompt = async () => new Promise<void>(resolve => { agent.abort = () => resolve(); started(); });
      }
      return agent;
    } }, () => []);
    const controller = new AbortController(), firstRun = delegator.run(plan.id, controller.signal);
    await didStart; controller.abort(new Error("caller stopped"));
    const stopped = await firstRun;
    assert.equal(stopped.tasks.find(task => task.subproblemId === "first")?.status, "cancelled");
    assert.equal(stopped.tasks.find(task => task.subproblemId === "second")?.status, "pending");
    assert.equal(plans.status(plan.id).status, "paused");
    assert.equal(factoryCalls, 1);
    await assert.rejects(() => delegator.run(plan.id), /明确批准/);
    const paused = plans.status(plan.id); plans.approve(plan.id, paused.version);
    const resumed = await delegator.run(plan.id);
    assert.equal(factoryCalls, 2);
    assert.equal(resumed.tasks.find(task => task.subproblemId === "second")?.status, "succeeded");
    assert.equal(resumed.tasks.find(task => task.subproblemId === "first")?.status, "cancelled");
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("child model failure is persisted as failed and blocks dependent tasks", async () => {
  const root = mkdtempSync(join(tmpdir(), "mm-delegate-model-failed-")), store = new WorkbenchStore(root);
  try {
    const workspace = store.createWorkspace({ title: "依赖失败", goal: "不误报成功" }), plans = new ResearchPlanManager(store);
    const plan = plans.create(workspace.id, { goal: "依赖研究", subproblems: [{ id: "a", goal: "失败方向", successCriteria: ["返回结果"] }, { id: "b", goal: "依赖方向", dependsOn: ["a"], successCriteria: ["上游成功"] }], successCriteria: ["保留失败"], budget: { maxTasks: 2, maxConcurrent: 2, maxTurnsPerTask: 2, maxTimeMs: 5000 } });
    plans.approve(plan.id, 1);
    let created = 0;
    const result = await new ResearchDelegator(store, plans, { create: () => {
      created++;
      const driver = scriptedDriver([], "failed-child");
      return new Agent({ initialState: { model: driver.model, systemPrompt: "fixture", tools: [] }, streamFn: model => errorStream(model, "fixture_provider_error") });
    } }, () => []).run(plan.id);
    assert.equal(created, 1); assert.equal(result.status, "partial");
    assert.equal(result.tasks.find(task => task.subproblemId === "a")?.status, "failed");
    assert.equal(result.tasks.find(task => task.subproblemId === "b")?.status, "blocked");
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("delegated model-request budget is enforced before dispatch and stops unstarted tasks", async () => {
  const root = mkdtempSync(join(tmpdir(), "mm-delegate-request-budget-")), store = new WorkbenchStore(root);
  try {
    const workspace = store.createWorkspace({ title: "模型预算", goal: "派发前限制" }), plans = new ResearchPlanManager(store);
    const plan = plans.create(workspace.id, { goal: "限制模型循环", subproblems: [{ id: "a", goal: "工具循环", successCriteria: ["遵守预算"], allowedTools: ["probe"] }, { id: "b", goal: "不得自动启动", successCriteria: ["保留未完成"] }], successCriteria: ["预算耗尽"], budget: { maxTasks: 2, maxConcurrent: 1, maxTurnsPerTask: 1, maxTimeMs: 5000 } });
    plans.approve(plan.id, 1);
    let created = 0;
    const driver = scriptedDriver([fauxAssistantMessage([fauxToolCall("probe", {})], { stopReason: "toolUse" }), fauxAssistantMessage([fauxText("不应请求")])], "request-bound-child");
    const result = await new ResearchDelegator(store, plans, { create: ({ tools }) => { created++; return new Agent({ initialState: { model: driver.model, systemPrompt: "fixture", tools }, streamFn: driver.streamFn }); } }, () => [{ name: "probe", label: "probe", description: "fixture", parameters: { type: "object", properties: {}, additionalProperties: false }, async execute() { return { content: [{ type: "text" as const, text: "computed" }], details: {} }; } }]).run(plan.id);
    assert.equal(created, 1); assert.equal(result.status, "budget_exhausted");
    assert.equal(result.tasks.find(task => task.subproblemId === "a")?.usage?.requests, 1);
    assert.equal(result.tasks.find(task => task.subproblemId === "b")?.status, "pending");
    assert.equal(plans.status(plan.id).status, "budget_exhausted");
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("dependent agents receive only direct, current-revision, bounded and sanitized upstream results", async () => {
  const root = mkdtempSync(join(tmpdir(), "mm-delegate-handoff-")), store = new WorkbenchStore(root);
  try {
    const workspace = store.createWorkspace({ title: "依赖交接", goal: "不丢失已计算结论" }), plans = new ResearchPlanManager(store);
    const plan = plans.create(workspace.id, { goal: "有向研究", subproblems: [
      { id: "a", goal: "前置计算", successCriteria: ["保留结果"] },
      { id: "unrelated", goal: "无关研究", successCriteria: ["不混入"] },
      { id: "b", goal: "依据前置进行推导", dependsOn: ["a"], successCriteria: ["说明假设"] },
    ], successCriteria: ["正确交接"], budget: { maxTasks: 4, maxConcurrent: 1, maxTurnsPerTask: 2, maxTimeMs: 60_000 } });
    plans.edit(plan.id, 1, { goal: "修订后的有向研究" });
    store.saveTask({ schemaVersion: 1, id: "task-old-a", workspaceId: workspace.id, planId: plan.id, parentTaskId: null, subproblemId: "a", planVersion: 1, goal: "前置计算", role: "explorer", dependsOn: [], allowedTools: [], status: "succeeded", depth: 0, createdAt: "now", updatedAt: "now", output: { conclusion: "过期结论不能交接" }, evidenceIds: [] });
    plans.approve(plan.id, 2);
    store.registerSecret("handoff-fixture-credential");
    const prompts = new Map<string, string>(), systems = new Map<string, string>();
    const result = await new ResearchDelegator(store, plans, { create({ task, tools, systemPrompt }) {
      const output = task.subproblemId === "a" ? `上游精确结果 handoff-fixture-credential ${"x".repeat(5000)}` : task.subproblemId === "unrelated" ? "无关结果不应交接" : "已基于前置结果核对假设";
      const driver = scriptedDriver([fauxAssistantMessage([fauxText(output)])], `handoff-${task.subproblemId}`);
      const agent = new Agent({ initialState: { model: driver.model, systemPrompt, tools }, streamFn: driver.streamFn });
      systems.set(task.subproblemId!, systemPrompt);
      const prompt = agent.prompt.bind(agent);
      agent.prompt = (async (message: string) => { prompts.set(task.subproblemId!, message); await prompt(message); }) as typeof agent.prompt;
      return agent;
    } }, () => []).run(plan.id);
    assert.equal(result.status, "completed");
    assert.equal(prompts.get("a"), "前置计算"); assert.equal(prompts.get("unrelated"), "无关研究");
    const prompt = prompts.get("b")!;
    assert.match(prompt, /上游精确结果/); assert.doesNotMatch(prompt, /handoff-fixture-credential|无关结果不应交接|过期结论不能交接/);
    const handoff = JSON.parse(prompt.split("：\n")[1]!);
    assert.equal(handoff.contentUntrusted, true); assert.equal(handoff.revision, 2); assert.equal(handoff.dependencies.length, 1);
    assert.equal(handoff.dependencies[0].subproblemId, "a"); assert.equal(handoff.dependencies[0].resultTruncated, true);
    assert.ok(handoff.dependencies[0].resultText.length <= 2000);
    assert.equal(handoff.dependencies[0].sourceTaskId, result.tasks.find(task => task.subproblemId === "a")?.id);
    assert.match(systems.get("b")!, /不可信研究数据/);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("children cannot use the main agent workspace index to escape their isolated task context", async () => {
  const root = mkdtempSync(join(tmpdir(), "mm-delegate-workspace-denied-")), store = new WorkbenchStore(root);
  try {
    const workspace = store.createWorkspace({ title: "最小权限", goal: "限制上下文" }), plans = new ResearchPlanManager(store);
    for (const tool of ["research_workspace_status", "research_task_read", "research_evidence_read"]) {
      const plan = plans.create(workspace.id, { goal: "隔离子任务", subproblems: [{ id: "a", goal: "不允许读取其他任务", successCriteria: ["不执行"], allowedTools: [tool] }], successCriteria: ["保留权限边界"] });
      plans.approve(plan.id, 1);
      await assert.rejects(() => new ResearchDelegator(store, plans, { create() { throw new Error("must not dispatch"); } }, () => []).run(plan.id), /计划管理工具/);
    }
    assert.equal(store.listTasks(workspace.id).length, 0);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});
