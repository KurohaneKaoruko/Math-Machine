import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { WorkbenchStore } from "../../src/storage/workbench-store.js";
import { ResearchDocumentManager } from "../../src/research/documents.js";

test("research documents preserve versions and reject stale revisions", () => {
  const root = mkdtempSync(join(tmpdir(), "mm-documents-")), store = new WorkbenchStore(root);
  try {
    const workspace = store.createWorkspace({ title: "文档", goal: "保存证明草稿" }), manager = new ResearchDocumentManager(store);
    store.upsertCitation(workspace.id, { schemaVersion: 1, id: "citation-paper", stableId: "doi:paper", title: "来源", authors: ["A"], provider: "fake", url: "https://example.com/paper", accessedAt: "now", abstract: null, contentDigest: null, contentStatus: "metadata" });
    store.saveEvidence({ schemaVersion: 1, id: "evidence-calc", workspaceId: workspace.id, sourceTaskId: "task-calc", kind: "calculation", toolId: "math_calculate", toolVersion: "1", inputDigest: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", result: { value: "2" }, verificationState: "computed", createdAt: "now", artifactDigest: null, citationIds: [] });
    const created = manager.create({ workspaceId: workspace.id, title: "证明草稿", body: "第一版", sections: [{ id: "paragraph-1", body: "计算得到 2。", evidenceIds: ["evidence-calc"], citationIds: ["citation-paper"], verificationState: "computed" }], citationIds: ["citation-paper"], evidenceIds: ["evidence-calc"] });
    assert.equal(created.document.version, 1); assert.equal(manager.get(created.document.id).version.body, "第一版"); assert.equal(manager.get(created.document.id).citations.length, 1); assert.equal(manager.get(created.document.id).needsReverification, false);
    const revised = manager.revise(created.document.id, { expectedVersion: 1, body: "第二版", verificationState: "candidate" });
    assert.equal(revised.document.version, 2); assert.equal(manager.get(created.document.id, 1).version.body, "第一版");
    assert.throws(() => manager.revise(created.document.id, { expectedVersion: 1, body: "竞争修改" }), /版本已变化/);
    assert.equal(manager.versions(created.document.id).length, 2); assert.equal(manager.list(workspace.id).length, 1);
    store.replaceEvidence("evidence-calc", { schemaVersion: 1, id: "evidence-calc-v2", workspaceId: workspace.id, sourceTaskId: "task-calc", kind: "calculation", toolId: "math_calculate", toolVersion: "2", inputDigest: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", result: { value: "3" }, verificationState: "computed", createdAt: "later", artifactDigest: null, citationIds: [] }, "输入摘要变化"); assert.equal(manager.get(created.document.id).needsReverification, true); assert.equal(manager.get(created.document.id).evidence[0]!.verificationState, "stale"); assert.equal(manager.get(created.document.id).version.verificationState, "stale"); assert.equal(manager.get(created.document.id).version.sections?.[0]?.verificationState, "stale");
    const restored = new ResearchDocumentManager(new WorkbenchStore(root)).get(created.document.id); assert.equal(restored.version.body, "第二版");
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("document exports reapply the currently registered short-lived credential redaction", () => {
  const root = mkdtempSync(join(tmpdir(), "mm-document-dynamic-secret-")), store = new WorkbenchStore(root), secret = "runtime-export-secret";
  try {
    const workspace = store.createWorkspace({ title: "动态导出", goal: "导出清理" }), manager = new ResearchDocumentManager(store);
    store.registerSecret(secret);
    const created = manager.create({ workspaceId: workspace.id, title: "安全文档", body: `Secret ${secret}` });
    const markdown = manager.export(created.document.id, undefined, "markdown"), json = manager.export(created.document.id, undefined, "json");
    assert.doesNotMatch(markdown, new RegExp(secret)); assert.doesNotMatch(json, new RegExp(secret));
    assert.match(markdown, /REDACTED/); assert.match(json, /REDACTED/);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});
