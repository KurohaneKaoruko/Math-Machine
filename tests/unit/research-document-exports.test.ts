import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { WorkbenchStore } from "../../src/storage/workbench-store.js";
import { ResearchDocumentManager } from "../../src/research/documents.js";

test("document exports preserve evidence boundaries and redact sensitive values and paths", () => {
  const root = mkdtempSync(join(tmpdir(), "mm-doc-export-")), store = new WorkbenchStore(root);
  try {
    const workspace = store.createWorkspace({ title: "导出", goal: "隐私" }), manager = new ResearchDocumentManager(store);
    store.upsertCitation(workspace.id, { schemaVersion: 1, id: "citation-export", stableId: "doi:export", title: "来源", authors: ["A"], provider: "fake", url: "https://example.com/source", accessedAt: "now", abstract: "公开摘要", contentDigest: null, contentStatus: "metadata" });
    store.saveEvidence({ schemaVersion: 1, id: "evidence-export", workspaceId: workspace.id, sourceTaskId: "task-1", kind: "calculation", toolId: "math_calculate", toolVersion: "1", inputDigest: "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc", result: { note: "key=sk-secret-value /home/nightx/private /opt/service/config", apiKey: "fixture-api-secret", environment: { SECRET_TOKEN: "fixture-env-secret" }, HOME: "/root/export/home", reasoning: "hidden reasoning" }, verificationState: "computed", createdAt: "now", artifactDigest: null, citationIds: ["citation-export"] });
    const document = manager.create({ workspaceId: workspace.id, title: "隐私测试", body: "结论草稿\n/home/nightx/private\nsk-secret-value", evidenceIds: ["evidence-export"], citationIds: ["citation-export"] });
    const json = manager.export(document.document.id, undefined, "json"), markdown = manager.export(document.document.id, undefined, "markdown");
    assert.match(json, /evidence-export|citation-export/); assert.match(markdown, /calculation/); assert.doesNotMatch(json, /sk-secret-value|fixture-api-secret|fixture-env-secret|\/root\/export\/home|\/home\/nightx\/private|\/opt\/service\/config|thinking|hidden reasoning/); assert.doesNotMatch(markdown, /sk-secret-value|fixture-api-secret|\/home\/nightx\/private/);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("document export size is bounded even when attached evidence is large", () => {
  const root = mkdtempSync(join(tmpdir(), "mm-doc-export-limit-")), store = new WorkbenchStore(root);
  try {
    const workspace = store.createWorkspace({ title: "导出上限", goal: "有界失败" }), manager = new ResearchDocumentManager(store);
    store.saveEvidence({ schemaVersion: 1, id: "evidence-large", workspaceId: workspace.id, sourceTaskId: "task-large", kind: "agent", toolId: "fixture", toolVersion: "1", inputDigest: "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff", result: { payload: "x".repeat(9 * 1024 * 1024) }, verificationState: "unverified", createdAt: "now", artifactDigest: null, citationIds: [] });
    const document = manager.create({ workspaceId: workspace.id, title: "有界导出", body: "正文", evidenceIds: ["evidence-large"] });
    assert.throws(() => manager.export(document.document.id), /size limit/);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});
