import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkbenchStore } from "../../src/storage/workbench-store.js";
import { ResearchPlanManager } from "../../src/research/orchestration.js";
import { ResearchDocumentManager } from "../../src/research/documents.js";
import { ResearchAggregator } from "../../src/research/aggregation.js";
import { readResearchEvidence, readResearchTask, researchExcerpt } from "../../src/research/workbench-inspection.js";
import { registerWorkbenchResearchTools, WorkbenchToolRegistry } from "../../src/research/workbench-tools.js";
import { digest } from "../../src/storage/store.js";

test("research result excerpts are byte-bounded without breaking UTF-8 characters", () => {
  const value = { text: "数🧮".repeat(10_000) }, excerpt = researchExcerpt(value);
  assert.equal(excerpt.truncated, true); assert.equal(excerpt.totalBytes, Buffer.byteLength(JSON.stringify(value)));
  assert.ok(Buffer.byteLength(excerpt.text) <= excerpt.limitBytes); assert.ok(JSON.stringify(value).startsWith(excerpt.text));
  assert.doesNotMatch(excerpt.text, /\uFFFD/);
  assert.deepEqual(JSON.parse(researchExcerpt({ result: "完整" }).text), { result: "完整" });
});

test("task and evidence inspections are scoped, sanitized, read-only, and explicit about historical and failed results", async () => {
  const root = mkdtempSync(join(tmpdir(), "mm-inspection-")), store = new WorkbenchStore(root);
  try {
    const workspace = store.createWorkspace({ title: "本工作区", goal: "复查来源" }), other = store.createWorkspace({ title: "其他", goal: "不可读取" });
    const plans = new ResearchPlanManager(store), plan = plans.create(workspace.id, { goal: "当前计划", subproblems: [{ id: "a", goal: "A", successCriteria: ["可核对"] }], successCriteria: ["只读"] });
    const task = store.saveTask({ schemaVersion: 1, id: "task-inspection-a", workspaceId: workspace.id, planId: plan.id, subproblemId: "a", planVersion: 1, goal: "A", role: "explorer", dependsOn: [], allowedTools: [], status: "failed", depth: 0, createdAt: "now", updatedAt: "now", output: { failure: "未证明 inspection-fixture-credential" }, evidenceIds: ["evidence-inspection"], activeTimeMs: 31 });
    store.registerSecret("inspection-fixture-credential");
    for (let n = 0; n < 18; n++) store.upsertCitation(workspace.id, { schemaVersion: 1, id: `citation-inspection-${n}`, stableId: `fixture:${n}`, title: "来源 inspection-fixture-credential", authors: [], provider: "offline", url: "https://example.test", accessedAt: "now", contentStatus: "metadata", contentPreview: "不应携带的文献正文" });
    const evidence = store.saveEvidence({ schemaVersion: 1, id: "evidence-inspection", workspaceId: workspace.id, sourceTaskId: task.id, toolId: "math_calculate", toolVersion: "fixture-1", kind: "calculation", inputDigest: "d".repeat(64), result: { text: "已保存而非新执行 " + "数🧮".repeat(6000) }, verificationState: "stale", createdAt: "now", citationIds: Array.from({ length: 18 }, (_, n) => `citation-inspection-${n}`) });
    const registry = new WorkbenchToolRegistry();
    registerWorkbenchResearchTools(registry, { store, workspaceId: workspace.id, plans, documents: new ResearchDocumentManager(store), aggregator: new ResearchAggregator(store, plans) });
    const before = store.verify().events, current = readResearchTask(store, workspace.id, task.id);
    assert.equal(current.task.currentRevision, true); assert.equal(current.task.status, "failed"); assert.equal(current.status, "succeeded");
    assert.equal(current.outputDigest, digest(store.getTask(task.id)!.output)); assert.equal(current.task.activeTimeMs, 31);
    const value = readResearchEvidence(store, workspace.id, evidence.id);
    assert.equal(value.result.truncated, true); assert.equal(value.evidence.verificationState, "stale");
    assert.equal(value.citations.length, 16); assert.equal(value.citationsTruncated, true); assert.equal(value.resultDigest, digest(evidence.result));
    assert.doesNotMatch(JSON.stringify([current, value]), /inspection-fixture-credential|不应携带的文献正文/);
    assert.throws(() => readResearchTask(store, other.id, task.id), /不属于/); assert.throws(() => readResearchEvidence(store, other.id, evidence.id), /不属于/);
    assert.throws(() => readResearchTask(store, workspace.id, "task-missing"), /不存在/);
    const tools = registry.nativeTools(undefined, { store, workspaceId: workspace.id, sourceTaskId: "session-inspection" });
    for (const [name, args] of [["research_task_read", { taskId: task.id }], ["research_evidence_read", { evidenceId: evidence.id }]] as const) {
      const tool = tools.find(item => item.name === name)!; assert.equal(tool.replay, "safe");
      const result = await tool.execute("inspect", args); assert.equal(result.isError, undefined); assert.equal((result.details as any).contentUntrusted, true);
    }
    assert.equal(store.verify().events, before, "explicit inspection tools must not create evidence or change plans");
    plans.edit(plan.id, 1, { goal: "第二修订" });
    assert.equal(readResearchTask(store, workspace.id, task.id).task.currentRevision, false);
    const denied = await tools.find(item => item.name === "research_task_read")!.execute("missing", { taskId: "task-missing" });
    assert.equal(denied.isError, true);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});
