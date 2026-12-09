import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkbenchStore } from "../../src/storage/workbench-store.js";

test("workbench store survives restart and excludes credentials/thinking content", () => {
  const root = mkdtempSync(join(tmpdir(), "mm-workbench-store-"));
  try {
    const first = new WorkbenchStore(root), workspace = first.createWorkspace({ title: "测试工作区", goal: "验证存储" }), session = first.createSession({ workspaceId: workspace.id, model: "fixture", provider: "fixture" });
    first.appendMessage(session.id, { role: "user", text: "请保存这个问题" });
    first.appendMessage(session.id, { role: "assistant", text: "已保存", details: { verificationState: "unverified", apiKey: "sk-secret-value", thinking: "private" } });
    first.upsertCitation(workspace.id, { schemaVersion: 1, id: "citation-1", stableId: "doi:fixture", title: "Fixture", authors: ["A"], year: 2026, provider: "fixture", url: "https://example.test/paper", accessedAt: "now", abstract: null, contentDigest: null, contentStatus: "metadata" });
    assert.equal(first.verify().events, 5); first.close();
    const second = new WorkbenchStore(root), restored = second.getSession(session.id)!;
    assert.equal(restored.messageCount, 2); assert.equal(second.listMessages(session.id)[1]?.text, "已保存"); assert.ok(second.getCitation("citation-1"));
    const serialized = JSON.stringify({ session: restored, messages: second.listMessages(session.id), events: second.events() });
    assert.doesNotMatch(serialized, /sk-secret-value|private/); assert.equal(second.verify().events, 5); second.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("workbench records are sanitized before persistence and storage capacity fails bounded", () => {
  const root = mkdtempSync(join(tmpdir(), "mm-workbench-capacity-")), store = new WorkbenchStore(root, { limits: { maxSessions: 1, maxMessagesPerSession: 1, maxEvents: 20, maxRecordBytes: 4096 } });
  try {
    const workspace = store.createWorkspace({ title: "安全", goal: "脱敏和容量" }), session = store.createSession({ workspaceId: workspace.id, model: "fixture", provider: "fixture" });
    assert.throws(() => store.createSession({ workspaceId: workspace.id, model: "second", provider: "fixture" }), /capacity limit/);
    store.appendMessage(session.id, { role: "user", text: "用户消息" });
    assert.throws(() => store.appendMessage(session.id, { role: "assistant", text: "超限消息" }), /message capacity/);
    store.saveEvidence({ schemaVersion: 1, id: "evidence-private", workspaceId: workspace.id, sourceTaskId: "task-private", kind: "calculation", toolId: "math_calculate", toolVersion: "1", inputDigest: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", result: { apiKey: "fixture-api-secret", environment: { SECRET_TOKEN: "fixture-env-secret" }, HOME: "/root/private/home", PATH: "/usr/local/bin", note: "/root/private/file sk-abcdefghijk" }, verificationState: "computed", createdAt: "now", artifactDigest: null, citationIds: [] });
    const evidence = JSON.stringify({ record: store.getEvidence("evidence-private"), events: store.events() });
    assert.doesNotMatch(evidence, /fixture-api-secret|fixture-env-secret|\/root\/private\/home|\/root\/private\/file|\/usr\/local\/bin|sk-abcdefghijk/);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("short-lived chat credentials are redacted from workbench writes", () => {
  const root = mkdtempSync(join(tmpdir(), "mm-workbench-secret-")), store = new WorkbenchStore(root);
  try {
    const workspace = store.createWorkspace({ title: "凭据", goal: "动态脱敏" }), session = store.createSession({ workspaceId: workspace.id, model: "fixture", provider: "fixture" });
    store.registerSecret("fixture-session-key");
    store.appendMessage(session.id, { role: "assistant", text: "fixture-session-key" });
    assert.doesNotMatch(JSON.stringify(store.listMessages(session.id)), /fixture-session-key/);
    store.unregisterSecret("fixture-session-key");
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("provider profiles persist model catalogs but never API credentials", () => {
  const root = mkdtempSync(join(tmpdir(), "mm-chat-provider-profile-")), secret = "only-in-runtime-provider-key";
  try {
    const first = new WorkbenchStore(root);
    first.registerSecret(secret);
    first.saveChatProvider({ id: "provider-fixture", name: "本地 fixture", api: "openai-completions", baseUrl: "http://localhost:1234/v1", models: ["small-model", "large/model"], defaultModel: "large/model", requiresKey: true, maxOutputTokens: 1024, createdAt: "2026-12-02T00:00:00.000Z", updatedAt: "2026-12-02T00:00:00.000Z" });
    const raw = first.db.prepare("SELECT data FROM chat_providers").get() as { data: string };
    assert.doesNotMatch(JSON.stringify({ profile: raw, events: first.events() }), new RegExp(secret));
    first.close();
    const second = new WorkbenchStore(root);
    assert.deepEqual(second.listChatProviders().map(provider => ({ id: provider.id, models: provider.models, defaultModel: provider.defaultModel })), [{ id: "provider-fixture", models: ["small-model", "large/model"], defaultModel: "large/model" }]);
    assert.equal(second.verify().events, 1);
    assert.equal(second.deleteChatProvider("provider-fixture"), true);
    assert.deepEqual(second.listChatProviders(), []);
    assert.equal(second.verify().events, 2);
    second.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("workbench event and serialized-record limits reject writes without partial events", () => {
  const root = mkdtempSync(join(tmpdir(), "mm-workbench-events-")), store = new WorkbenchStore(root, { limits: { maxEvents: 1, maxRecordBytes: 1024 } });
  try {
    store.createWorkspace({ title: "有限容量", goal: "事件上限" });
    assert.throws(() => store.createWorkspace({ title: "第二工作区", goal: "事件应该被拒绝" }), /event capacity/);
    assert.equal(store.verify().events, 1);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("first and last user summaries stay ordered, isolated, and redacted across a restart", () => {
  const root = mkdtempSync(join(tmpdir(), "mm-workbench-summaries-"));
  let store = new WorkbenchStore(root);
  try {
    const workspace = store.createWorkspace({ title: "会话摘要", goal: "稳定标题" });
    const first = store.createSession({ workspaceId: workspace.id, model: "fixture", provider: "fixture" });
    const second = store.createSession({ workspaceId: workspace.id, model: "fixture", provider: "fixture" });
    assert.equal(store.firstUserMessage(first.id), null); assert.equal(store.lastUserMessage(first.id), null);
    store.registerSecret("history-fixture-credential");
    store.appendMessage(first.id, { role: "assistant", text: "助手开场不作为标题" });
    store.appendMessage(first.id, { role: "user", text: "最初研究问题 history-fixture-credential" });
    store.appendMessage(first.id, { role: "tool", text: "工具记录不作为摘要" });
    store.appendMessage(first.id, { role: "user", text: "批准计划后继续" });
    store.appendMessage(second.id, { role: "user", text: "另一个会话的问题" });
    store.close(); store = new WorkbenchStore(root);
    assert.match(store.firstUserMessage(first.id)!, /最初研究问题/);
    assert.doesNotMatch(store.firstUserMessage(first.id)!, /history-fixture-credential/);
    assert.equal(store.lastUserMessage(first.id), "批准计划后继续");
    assert.equal(store.firstUserMessage(second.id), "另一个会话的问题");
    assert.throws(() => store.firstUserMessage("session-missing"), /not found/);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});
