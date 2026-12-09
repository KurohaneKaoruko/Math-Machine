import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { WorkbenchStore } from "../../src/storage/workbench-store.js";
import { ResearchPlanManager } from "../../src/research/orchestration.js";
import { ResearchAggregator } from "../../src/research/aggregation.js";

test("research aggregation preserves conflicting sourced findings and partial status", () => {
  const root = mkdtempSync(join(tmpdir(), "mm-aggregate-")), store = new WorkbenchStore(root);
  try {
    const workspace = store.createWorkspace({ title: "汇总", goal: "冲突" }), plans = new ResearchPlanManager(store), plan = plans.create(workspace.id, { goal: "判断命题", subproblems: [{ id: "a", goal: "A", successCriteria: ["A"] }, { id: "b", goal: "B", successCriteria: ["B"] }, { id: "c", goal: "C", successCriteria: ["C"] }], successCriteria: ["保留冲突"], budget: { maxTasks: 3, maxConcurrent: 2, maxTurnsPerTask: 2, maxTimeMs: 10_000 } });
    for (const [id, conclusion] of [["a", "成立"], ["b", "不成立"]] as const) store.saveTask({ schemaVersion: 1, id: `task-${id}`, workspaceId: workspace.id, planId: plan.id, parentTaskId: null, goal: id, role: "explorer", dependsOn: [], allowedTools: [], status: "succeeded", depth: 0, createdAt: "now", updatedAt: "now", output: { claim: "命题 P", conclusion, sourceTaskId: `task-${id}` }, evidenceIds: [] });
    store.saveTask({ schemaVersion: 1, id: "task-c", workspaceId: workspace.id, planId: plan.id, parentTaskId: null, goal: "c", role: "explorer", dependsOn: [], allowedTools: [], status: "failed", depth: 0, createdAt: "now", updatedAt: "now", output: { failure: "超时" }, evidenceIds: [] });
    const before = store.verify().events, summary = new ResearchAggregator(store, plans).summarize(plan.id);
    assert.equal(summary.status, "partial", "a failed task does not by itself prove that the runtime budget expired"); assert.equal(summary.conflicts.length, 1); assert.equal(summary.conflicts[0]!.findings.length, 2); assert.deepEqual(summary.incompleteTaskIds, ["task-c"]);
    assert.equal(store.verify().events, before); assert.equal(plans.status(plan.id).status, "draft");
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("summary reads never finish empty plans or reuse results from a previous revision", () => {
  const root = mkdtempSync(join(tmpdir(), "mm-aggregate-read-only-")), store = new WorkbenchStore(root);
  try {
    const workspace = store.createWorkspace({ title: "只读", goal: "不要自动批准或完成" }), plans = new ResearchPlanManager(store);
    let plan = plans.create(workspace.id, { goal: "检查空计划", subproblems: [{ id: "a", goal: "A", successCriteria: ["有任务"] }], successCriteria: ["有来源"] });
    const aggregator = new ResearchAggregator(store, plans), before = store.verify().events;
    const empty = aggregator.summarize(plan.id);
    assert.equal(empty.status, "partial"); assert.deepEqual(empty.missingSubproblemIds, ["a"]); assert.equal(empty.totalFindings, 0);
    assert.equal(store.verify().events, before); assert.equal(plans.status(plan.id).status, "draft");
    store.saveTask({ schemaVersion: 1, id: "task-legacy-a", workspaceId: workspace.id, planId: plan.id, goal: "A", role: "explorer", dependsOn: [], allowedTools: [], status: "succeeded", depth: 0, createdAt: "now", updatedAt: "now", output: { conclusion: "仅属于第一修订" }, evidenceIds: [] });
    assert.equal(aggregator.summarize(plan.id).status, "completed");
    plan = plans.edit(plan.id, plan.version, { goal: "第二修订" });
    const current = aggregator.summarize(plan.id);
    assert.equal(current.revision, 2); assert.equal(current.status, "partial"); assert.equal(current.findings.length, 0);
    assert.doesNotMatch(JSON.stringify(current), /仅属于第一修订/);
    plans.setStatus(plan.id, "budget_exhausted"); assert.equal(aggregator.summarize(plan.id).status, "budget_exhausted");
    plans.cancel(plan.id); assert.equal(aggregator.summarize(plan.id).status, "cancelled");
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("summary previews are bounded without comparing truncated or missing conclusions as conflicts", () => {
  const root = mkdtempSync(join(tmpdir(), "mm-aggregate-bounds-")), store = new WorkbenchStore(root);
  try {
    const workspace = store.createWorkspace({ title: "有界汇总", goal: "不丢失截断边界" }), plans = new ResearchPlanManager(store);
    const plan = plans.create(workspace.id, { goal: "长结果", subproblems: [{ id: "a", goal: "A", successCriteria: ["来源"] }], successCriteria: ["有界"] });
    const prefix = "结论".repeat(2000), claimPrefix = "命题".repeat(2000);
    for (let index = 0; index < 40; index++) store.saveTask({ schemaVersion: 1, id: `task-${String(index).padStart(2, "0")}-a`, workspaceId: workspace.id, planId: plan.id, subproblemId: "a", goal: "目标".repeat(2000), role: "explorer", dependsOn: [], allowedTools: [], status: "succeeded", depth: 0, createdAt: "now", updatedAt: "now", output: index < 2 ? { claim: "相同命题", conclusion: `${prefix}${index}` } : index < 4 ? { claim: `${claimPrefix}${index}`, conclusion: String(index) } : index === 4 ? { claim: "相同命题" } : { conclusion: prefix }, evidenceIds: Array.from({ length: 9 }, (_, n) => `evidence-${index}-${n}`) });
    const value = new ResearchAggregator(store, plans).summarize(plan.id);
    assert.equal(value.totalFindings, 40); assert.equal(value.findings.length, 32); assert.equal(value.omittedTaskIds.length, 8);
    assert.equal(value.truncated, true); assert.equal(value.findings[0]!.truncated, true); assert.equal(value.findings[0]!.evidenceIds.length, 8);
    assert.ok(value.findings[0]!.conclusion!.length <= 600); assert.equal(value.totalConflicts, 1);
    assert.equal(value.conflicts[0]!.findings.length, 2, "missing conclusions are not opposing conclusions");
    assert.ok(Buffer.byteLength(JSON.stringify(value)) < 512 * 1024);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("a plan that successfully uses its full task allowance is completed, not budget-exhausted", () => {
  const root = mkdtempSync(join(tmpdir(), "mm-aggregate-complete-")), store = new WorkbenchStore(root);
  try {
    const workspace = store.createWorkspace({ title: "完整预算", goal: "完成计划" }), plans = new ResearchPlanManager(store);
    const plan = plans.create(workspace.id, { goal: "完成全部任务", subproblems: [{ id: "only", goal: "唯一任务", successCriteria: ["完成"] }], successCriteria: ["成功"], budget: { maxTasks: 1, maxConcurrent: 1, maxTurnsPerTask: 2, maxTimeMs: 5000 } });
    plans.approve(plan.id, 1);
    store.saveTask({ schemaVersion: 1, id: "task-only", workspaceId: workspace.id, planId: plan.id, parentTaskId: null, subproblemId: "only", planVersion: plan.revision, goal: "唯一任务", role: "explorer", dependsOn: [], allowedTools: [], status: "succeeded", depth: 0, createdAt: "now", updatedAt: "now", output: { conclusion: "完成" }, evidenceIds: [] });
    assert.equal(new ResearchAggregator(store, plans).summarize(plan.id).status, "completed");
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});
