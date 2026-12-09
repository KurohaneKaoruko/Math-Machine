import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkbenchStore } from "../../src/storage/workbench-store.js";
import { ResearchPlanManager } from "../../src/research/orchestration.js";
import { readWorkbenchContext } from "../../src/research/workbench-context.js";

test("workspace context is read-only, scoped, and counts only the current plan revision", () => {
  const root = mkdtempSync(join(tmpdir(), "mm-workbench-context-")), store = new WorkbenchStore(root);
  try {
    const workspace = store.createWorkspace({ title: "当前研究", goal: "保持版本边界" }), other = store.createWorkspace({ title: "其他研究", goal: "不可混入" });
    const plans = new ResearchPlanManager(store);
    const input = { goal: "检查工作区状态", subproblems: [{ id: "a", goal: "当前子问题", successCriteria: ["执行不是证明"] }], successCriteria: ["版本一致"] };
    const plan = plans.create(workspace.id, input);
    plans.create(other.id, { ...input, goal: "另一工作区的秘密目标" });
    const base = { schemaVersion: 1 as const, workspaceId: workspace.id, planId: plan.id, parentTaskId: null, subproblemId: "a", goal: "当前子问题", role: "explorer" as const, dependsOn: [], allowedTools: [], depth: 0, createdAt: "now", updatedAt: "now", evidenceIds: [] };
    store.saveTask({ ...base, id: "task-old-a", planVersion: 1, status: "succeeded", activeTimeMs: 17, output: { conclusion: "旧修订的结论不应出现在索引" } });
    plans.edit(plan.id, 1, { goal: "新修订研究" });
    store.saveTask({ ...base, id: "task-current-a", planVersion: 2, status: "running", activeTimeMs: 21, output: null });
    const before = store.verify().events, value = readWorkbenchContext(store, workspace.id);
    assert.equal(store.verify().events, before, "status reads must not create persistence events");
    assert.equal(value.contentUntrusted, true); assert.match(value.verificationBoundary, /不表示结论已证明/);
    assert.equal(value.counts.tasks, 1); assert.equal(value.plans[0].revision, 2); assert.equal(value.plans[0].requiresApproval, true);
    assert.equal(value.plans[0].taskCounts.running, 1); assert.equal(value.plans[0].taskCounts.succeeded, 0);
    assert.equal(value.plans[0].activeTimeMs, 38, "time budget remains cumulative across revisions");
    assert.deepEqual(value.tasks.map((task: any) => task.id), ["task-current-a"]);
    assert.doesNotMatch(JSON.stringify(value), /旧修订的结论|另一工作区的秘密目标/);
    assert.throws(() => readWorkbenchContext(store, "workspace-missing"), /不存在/);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("workspace evidence and citation indexes are bounded, recent, sanitized, and omit raw results", () => {
  const root = mkdtempSync(join(tmpdir(), "mm-workbench-context-index-")), store = new WorkbenchStore(root);
  try {
    const workspace = store.createWorkspace({ title: "证据索引", goal: "限制上下文" });
    store.registerSecret("context-fixture-secret");
    for (let index = 0; index < 26; index++) {
      // Reverse the lexical IDs to ensure insertion order, not random IDs, determines recency.
      const suffix = String(99 - index), citationId = `citation-${suffix}`;
      store.upsertCitation(workspace.id, { schemaVersion: 1, id: citationId, stableId: `fixture:${suffix}`, title: `来源 ${index} context-fixture-secret`, authors: [], provider: "offline-fixture", url: "https://example.test/source", accessedAt: "now", contentStatus: "metadata", contentPreview: "不应携带的正文" });
      store.saveEvidence({ schemaVersion: 1, id: `evidence-${suffix}`, workspaceId: workspace.id, sourceTaskId: "task-source", kind: "calculation", toolId: "math_calculate", toolVersion: "1", inputDigest: "e".repeat(64), result: { text: "不应携带的完整结果" }, verificationState: "computed", createdAt: "now", citationIds: [citationId] });
    }
    const value = readWorkbenchContext(store, workspace.id);
    assert.equal(value.evidence.length, 24); assert.equal(value.citations.length, 24);
    assert.equal(value.evidence[0].id, "evidence-74"); assert.equal(value.citations[0].id, "citation-74");
    assert.deepEqual(value.evidence[0].citationIds, ["citation-74"]);
    assert.equal(value.counts.evidence, 26); assert.equal(value.truncated.evidence, true); assert.equal(value.truncated.citations, true);
    assert.doesNotMatch(JSON.stringify(value), /context-fixture-secret|不应携带的正文|不应携带的完整结果/);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});
