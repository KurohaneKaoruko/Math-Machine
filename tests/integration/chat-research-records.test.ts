import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkbenchStore } from "../../src/storage/workbench-store.js";
import { ResearchPlanManager } from "../../src/research/orchestration.js";
import { ResearchDocumentManager } from "../../src/research/documents.js";
import { ChatSessionManager } from "../../src/web/chat.js";
import { createWebServer } from "../../src/web/server.js";

test("saved research records can be inspected and revised without configuring a model or replaying tools", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mm-chat-records-")), dataRoot = join(root, "data"), store = new WorkbenchStore(join(dataRoot, "workbench"));
  const workspace = store.createWorkspace({ title: "本地成果", goal: "只读取已保存内容" }), other = store.createWorkspace({ title: "另一会话", goal: "不应混入" });
  const session = store.createSession({ id: randomUUID(), workspaceId: workspace.id, model: "unconfigured", provider: "offline" }), otherSession = store.createSession({ id: randomUUID(), workspaceId: other.id, model: "unconfigured", provider: "offline" });
  let agentCreations = 0;
  const chat = new ChatSessionManager({ store, createAgent() { agentCreations++; throw new Error("reads must not instantiate an agent"); } });
  const plans = new ResearchPlanManager(store), documents = new ResearchDocumentManager(store);
  const plan = plans.create(workspace.id, { goal: "保留未完成项", subproblems: [{ id: "a", goal: "已探索方向", successCriteria: ["留下来源"] }, { id: "b", goal: "未启动方向", successCriteria: ["不伪装完成"] }], successCriteria: ["可追溯"] });
  const task = store.saveTask({ schemaVersion: 1, id: "task-records-a", workspaceId: workspace.id, planId: plan.id, subproblemId: "a", planVersion: 1, goal: "已探索方向", role: "explorer", dependsOn: [], allowedTools: ["math_calculate"], status: "succeeded", depth: 0, createdAt: "now", updatedAt: "now", output: { conclusion: "计算证据不是证明" }, evidenceIds: ["evidence-records"] });
  store.registerSecret("records-fixture-credential");
  store.upsertCitation(workspace.id, { schemaVersion: 1, id: "citation-records", stableId: "fixture:records", title: "来源 records-fixture-credential", authors: [], provider: "offline", accessedAt: "now", contentStatus: "metadata", url: "https://example.test/source" });
  store.saveEvidence({ schemaVersion: 1, id: "evidence-records", workspaceId: workspace.id, sourceTaskId: task.id, toolId: "math_calculate", toolVersion: "fixture-1", kind: "calculation", inputDigest: "a".repeat(64), result: { status: "succeeded", value: "2", note: "records-fixture-credential" }, verificationState: "computed", createdAt: "now", citationIds: ["citation-records"] });
  const originalBody = `# 完整长正文\n\n${"数学正文".repeat(10_000)}\n末尾必须保留`;
  const section = { id: "formal-section", body: "旧分节内容", evidenceIds: ["evidence-records"], citationIds: ["citation-records"], verificationState: "formal" as const };
  const created = documents.create({ workspaceId: workspace.id, sessionId: session.id, title: "研究文档", body: originalBody, sections: [section] });
  documents.revise(created.document.id, { expectedVersion: 1, body: originalBody, sections: [section], verificationState: "formal" });
  const server = createWebServer({ host: "127.0.0.1", port: 0, dataRoot, chatSessions: chat }), address = await server.listen(), base = `http://${address.host}:${address.port}`;
  const path = (suffix: string, id = session.id) => `${base}/api/chat/sessions/${id}/${suffix}`;
  const jsonRequest = (method: string, value: unknown) => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(value) });
  const docPath = `documents/${created.document.id}`;
  try {
    const before = store.verify().events;
    const detail = await (await fetch(path(`tasks/${task.id}`))).json();
    assert.equal(detail.task.currentRevision, true); assert.equal(detail.task.status, "succeeded"); assert.match(detail.verificationBoundary, /不表示结论已证明/);
    const evidenceResponse = await fetch(path("evidence/evidence-records")), evidenceText = await evidenceResponse.text(), evidence = JSON.parse(evidenceText);
    assert.equal(evidenceResponse.status, 200); assert.equal(evidence.evidence.verificationState, "computed"); assert.equal(evidence.citations[0].id, "citation-records");
    assert.doesNotMatch(evidenceText, /records-fixture-credential/);
    const summary = await (await fetch(path(`plans/${plan.id}/summary`))).json();
    assert.equal(summary.status, "partial"); assert.deepEqual(summary.missingSubproblemIds, ["b"]); assert.equal(summary.planStatus, "draft");
    const view = await (await fetch(path(docPath))).json();
    assert.equal(view.version.body, originalBody, "the document editor must not receive a silently truncated body"); assert.equal(view.latestVersion, 2);
    const history = await (await fetch(path(`${docPath}/versions`))).json();
    assert.deepEqual(history.versions.map((item: any) => item.version), [2, 1]); assert.equal(history.total, 2); assert.equal(history.versions[0].body, undefined);
    assert.equal(store.verify().events, before, "all reads must leave the audit chain and plan unchanged");
    for (const suffix of [`tasks/${task.id}`, "evidence/evidence-records", docPath, `${docPath}/versions`, `plans/${plan.id}/summary`]) {
      const response = await fetch(path(suffix, otherSession.id)); assert.ok([400, 404].includes(response.status)); assert.doesNotMatch(await response.text(), /计算证据不是证明|完整长正文/);
    }
    for (const value of [0, -1, 1.5, "bad"]) assert.equal((await fetch(path(`${docPath}?version=${value}`))).status, 400);
    for (const input of [{ expectedVersion: 0, title: "有效", body: "有效" }, { expectedVersion: 2, body: "不能缺标题" }, { expectedVersion: 2, title: "有效", body: "  " }, { expectedVersion: 2, title: "有效", body: "有效", verificationState: "formal" }]) assert.equal((await fetch(path(docPath), jsonRequest("PATCH", input))).status, 400);
    assert.equal(store.verify().events, before);
    const revisedBody = `# 用户修订\n\n${originalBody}\n新的完整末尾`;
    const updatedResponse = await fetch(path(docPath), jsonRequest("PATCH", { expectedVersion: 2, title: "修订后的研究", body: revisedBody }));
    assert.equal(updatedResponse.status, 200); const updated = await updatedResponse.json();
    assert.equal(updated.version.version, 3); assert.equal(updated.version.body, revisedBody); assert.equal(updated.version.verificationState, "unverified");
    assert.deepEqual(updated.version.sections, []); assert.deepEqual(updated.version.evidenceIds, ["evidence-records"]); assert.deepEqual(updated.version.citationIds, ["citation-records"]);
    const exported = await (await fetch(`${base}/api/documents/${created.document.id}/export?format=markdown`)).text();
    assert.ok(exported.includes(revisedBody), "clearing old sections must not erase the revised body from Markdown exports");
    const afterSave = store.verify().events;
    const conflict = await fetch(path(docPath), jsonRequest("PATCH", { expectedVersion: 2, title: "不得覆盖", body: "旧草稿" })); assert.equal(conflict.status, 409);
    assert.equal(store.verify().events, afterSave); assert.equal(store.getDocument(created.document.id)!.version, 3);
    const old = await (await fetch(path(`${docPath}?version=2`))).json(); assert.equal(old.version.body, originalBody); assert.equal(old.version.verificationState, "formal");
    assert.equal(old.latestVersion, 3); assert.equal(old.document.title, "修订后的研究", "titles are document metadata, not historical body metadata");
    const savedSummary = await fetch(path(`plans/${plan.id}/document`), jsonRequest("POST", {})); assert.equal(savedSummary.status, 201);
    const saved = await savedSummary.json(); assert.match(saved.version.body, /不是完整|未启动子问题：1|计算证据不是证明/);
    assert.deepEqual(saved.version.evidenceIds, ["evidence-records"]); assert.deepEqual(saved.version.citationIds, ["citation-records"]);
    assert.equal(plans.status(plan.id).status, "draft"); assert.equal(agentCreations, 0);
    const restored = new ChatSessionManager({ store, createAgent() { throw new Error("must not restore a model"); } });
    assert.equal(restored.documentDetail(session.id, created.document.id).version.body, revisedBody);
    assert.equal(restored.planSummary(session.id, plan.id).status, "partial");
    const script = await fetch(`${base}/research-details.js`); assert.equal(script.status, 200); assert.match(script.headers.get("content-type")!, /javascript/);
  } finally { await server.close(); store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("document version metadata is recent, bounded, and does not expose old bodies", () => {
  const root = mkdtempSync(join(tmpdir(), "mm-document-version-index-")), store = new WorkbenchStore(root);
  try {
    const workspace = store.createWorkspace({ title: "版本", goal: "有界历史" }), manager = new ResearchDocumentManager(store);
    const created = manager.create({ workspaceId: workspace.id, title: "版本化", body: "不可混入索引的正文" });
    for (let version = 1; version < 66; version++) manager.revise(created.document.id, { expectedVersion: version, body: `不可混入索引的正文 ${version + 1}` });
    const before = store.verify().events, history = store.listDocumentVersionSummaries(created.document.id);
    assert.equal(history.total, 66); assert.equal(history.truncated, true); assert.equal(history.versions.length, 64);
    assert.equal(history.versions[0]!.version, 66); assert.equal(history.versions.at(-1)!.version, 3); assert.doesNotMatch(JSON.stringify(history), /不可混入索引的正文/);
    assert.equal(store.verify().events, before); assert.throws(() => store.listDocumentVersionSummaries(created.document.id, 0), /limit/);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});
