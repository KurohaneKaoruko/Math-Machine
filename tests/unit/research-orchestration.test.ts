import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { WorkbenchStore } from "../../src/storage/workbench-store.js";
import { ResearchPlanManager } from "../../src/research/orchestration.js";

function fixture() { const root = mkdtempSync(join(tmpdir(), "mm-plan-")); const store = new WorkbenchStore(root); const workspace = store.createWorkspace({ title: "计划测试", goal: "验证计划" }); return { root, store, workspace }; }

test("research plans validate, persist, edit, approve, cancel and restore", () => {
  const { root, store, workspace } = fixture();
  try {
    const manager = new ResearchPlanManager(store), created = manager.create(workspace.id, { goal: "研究素数", subproblems: [{ id: "definition", goal: "整理定义", successCriteria: ["定义明确"] }, { id: "search", goal: "检查已知结果", dependsOn: ["definition"], successCriteria: ["记录来源"] }], successCriteria: ["得到可审计方向"], unknowns: ["是否存在反例"] });
    assert.equal(created.status, "draft"); assert.equal(created.version, 1);
    const edited = manager.edit(created.id, 1, { unknowns: ["是否存在反例", "边界在哪里"] }); assert.equal(edited.version, 2);
    const approved = manager.approve(created.id, 2); assert.equal(approved.status, "approved");
    const restored = new ResearchPlanManager(store).status(created.id); assert.equal(restored.status, "approved");
    assert.equal(manager.cancel(created.id).status, "cancelled");
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("invalid plans never persist", () => {
  const { root, store, workspace } = fixture();
  try {
    const manager = new ResearchPlanManager(store);
    assert.throws(() => manager.create(workspace.id, { goal: "循环", subproblems: [{ id: "a", goal: "a", dependsOn: ["b"], successCriteria: ["x"] }, { id: "b", goal: "b", dependsOn: ["a"], successCriteria: ["y"] }], successCriteria: ["none"] }), /循环/);
    assert.equal(manager.list(workspace.id).length, 0);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("editing a paused plan returns it to draft and requires a fresh approval", () => {
  const { root, store, workspace } = fixture();
  try {
    const manager = new ResearchPlanManager(store), created = manager.create(workspace.id, { goal: "暂停后修改", subproblems: [{ id: "a", goal: "方向", successCriteria: ["完成"] }], successCriteria: ["记录"] });
    const approved = manager.approve(created.id, 1), paused = manager.setStatus(approved.id, "paused");
    const edited = manager.edit(paused.id, paused.version, { goal: "暂停后修改的新目标" });
    assert.equal(edited.status, "draft");
    assert.equal(manager.approve(edited.id, edited.version).status, "approved");
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});
