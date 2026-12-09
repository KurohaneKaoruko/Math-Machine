import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Agent } from "@earendil-works/pi-agent-core";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";
import { scriptedDriver } from "../../src/agents/runner.js";
import { ResearchDocumentManager } from "../../src/research/documents.js";
import { WorkbenchStore } from "../../src/storage/workbench-store.js";
import { ChatSessionManager } from "../../src/web/chat.js";
import { createWebServer } from "../../src/web/server.js";

test("offline conversation can be saved, extended with evidence, exported and restored by version", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mm-research-doc-flow-")), dataRoot = join(root, "data"), workbench = new WorkbenchStore(join(dataRoot, "workbench"));
  const driver = scriptedDriver([fauxAssistantMessage([fauxText("计算得到 2。")])], "document-flow-fixture");
  const chat = new ChatSessionManager({ store: workbench, createAgent: (_config, tools) => new Agent({ initialState: { model: driver.model, systemPrompt: "offline fixture", tools }, streamFn: driver.streamFn }) });
  const server = createWebServer({ host: "127.0.0.1", port: 0, dataRoot, chatSessions: chat });
  const address = await server.listen(), base = `http://${address.host}:${address.port}`;
  try {
    const sessionResponse = await fetch(`${base}/api/chat/sessions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ baseUrl: "http://127.0.0.1:1234/v1", model: "fixture", apiKey: "offline-fixture-key" }) });
    assert.equal(sessionResponse.status, 201); const session = await sessionResponse.json() as { sessionId: string };
    const chatResponse = await fetch(`${base}/api/chat/sessions/${session.sessionId}/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "请计算 1+1 并保存推导。" }) });
    assert.equal(chatResponse.status, 200); assert.match(await chatResponse.text(), /计算得到 2/);

    const createdResponse = await fetch(`${base}/api/chat/sessions/${session.sessionId}/documents`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "离线推导草稿" }) });
    assert.equal(createdResponse.status, 201); const created = await createdResponse.json() as any;
    assert.match(created.version.body, /请计算 1\+1/); assert.match(created.version.body, /计算得到 2/);

    const savedSession = workbench.getSession(session.sessionId)!;
    workbench.upsertCitation(savedSession.workspaceId, { schemaVersion: 1, id: "citation-flow", stableId: "doi:flow", title: "离线来源", authors: ["Fixture"], provider: "offline-fixture", url: "https://example.com/source", accessedAt: "2026-12-02T00:00:00.000Z", abstract: "本地测试来源", contentDigest: null, contentStatus: "metadata" });
    workbench.saveEvidence({ schemaVersion: 1, id: "evidence-flow", workspaceId: savedSession.workspaceId, sourceTaskId: "task-flow", kind: "calculation", toolId: "math_calculate", toolVersion: "fixture-1", inputDigest: "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd", result: { value: "2", note: "source /root/private/internal sk-fixture-secret" }, verificationState: "computed", createdAt: "2026-12-02T00:00:00.000Z", artifactDigest: null, citationIds: ["citation-flow"] });
    const appendResponse = await fetch(`${base}/api/documents/${created.document.id}/append`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedVersion: 1, body: "附加精确计算证据：1+1=2。", evidenceIds: ["evidence-flow"], citationIds: ["citation-flow"] }) });
    assert.equal(appendResponse.status, 200); const appended = await appendResponse.json() as any; assert.equal(appended.document.version, 2);

    const markdownResponse = await fetch(`${base}/api/documents/${created.document.id}/export?format=markdown`), markdown = await markdownResponse.text();
    assert.equal(markdownResponse.headers.get("content-type"), "text/markdown; charset=utf-8"); assert.match(markdown, /附加精确计算证据/); assert.match(markdown, /citation-flow|离线来源/); assert.match(markdown, /evidence-flow/); assert.doesNotMatch(markdown, /sk-fixture-secret|\/root\/private\/internal/);
    const jsonResponse = await fetch(`${base}/api/documents/${created.document.id}/export?format=json`), exported = await jsonResponse.json() as any;
    assert.equal(jsonResponse.headers.get("content-type"), "application/json; charset=utf-8"); assert.equal(exported.version.version, 2); assert.equal(exported.evidence[0].verificationState, "computed"); assert.equal(exported.needsReverification, false); assert.doesNotMatch(JSON.stringify(exported), /sk-fixture-secret|\/root\/private\/internal/);
    const historical = await (await fetch(`${base}/api/documents/${created.document.id}?version=1`)).json() as any;
    assert.equal(historical.document.version, 1); assert.match(historical.version.body, /請|请计算/); assert.equal((await (await fetch(`${base}/api/documents/${created.document.id}/versions`)).json() as any).versions.length, 2);
    const staleAppend = await fetch(`${base}/api/documents/${created.document.id}/append`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedVersion: 1, body: "不能覆盖旧版" }) });
    assert.equal(staleAppend.status, 409);
    const manager = new ResearchDocumentManager(workbench); assert.equal(manager.get(created.document.id).version.version, 2);
  } finally { await server.close(); workbench.close(); rmSync(root, { recursive: true, force: true }); }
});
