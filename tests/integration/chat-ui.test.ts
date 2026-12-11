import test from "node:test";
import assert from "node:assert/strict";
import { Agent } from "@earendil-works/pi-agent-core";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";
import { scriptedDriver } from "../../src/agents/runner.js";
import { ChatSessionManager } from "../../src/web/chat.js";
import { WorkbenchStore } from "../../src/storage/workbench-store.js";
import { createWebServer } from "../../src/web/server.js";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";

test("the web server serves all rich-reply assets locally with usable MIME types", async () => {
  const root = mkdtempSync(join(tmpdir(), "mm-rich-assets-")), server = createWebServer({ host: "127.0.0.1", port: 0, dataRoot: root });
  const address = await server.listen(), base = `http://${address.host}:${address.port}`;
  try {
    for (const [path, type] of [["/message-format.js", "text/javascript"], ["/vendor/marked.js", "text/javascript"], ["/vendor/katex.js", "text/javascript"], ["/vendor/katex.min.css", "text/css"], ["/vendor/fonts/KaTeX_Main-Regular.woff2", "font/woff2"]]) {
      const response = await fetch(base + path); assert.equal(response.status, 200, path); assert.ok(response.headers.get("content-type")?.startsWith(type!), path); assert.equal(response.headers.get("x-content-type-options"), "nosniff"); assert.ok((await response.arrayBuffer()).byteLength > 0);
    }
  } finally { await server.close(); rmSync(root, { recursive: true, force: true }); }
});

test("chat SSE exposes progress, token, completion and safe config errors", { timeout: 30_000 }, async () => {
  const driver = scriptedDriver([fauxAssistantMessage([fauxText("答案")])], "chat-http-fixture");
  const chat = new ChatSessionManager({ createAgent: (_config, tools) => new Agent({ initialState: { model: driver.model, systemPrompt: "fixture", tools }, streamFn: driver.streamFn }) });
  const root = mkdtempSync(join(tmpdir(), "mm-chat-http-")), server = createWebServer({ host: "127.0.0.1", port: 0, dataRoot: join(root, "data"), chatSessions: chat });
  const address = await server.listen(), base = `http://${address.host}:${address.port}`;
  try {
    const invalid = await fetch(`${base}/api/chat/sessions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ baseUrl: "http://127.0.0.1:1234/v1", model: "fixture", apiKey: "short" }) });
    assert.equal(invalid.status, 400); assert.doesNotMatch(await invalid.text(), /short/);
    const created = await (await fetch(`${base}/api/chat/sessions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ baseUrl: "http://127.0.0.1:1234/v1", model: "fixture", apiKey: "fixture-key" }) })).json();
    const sessions = await (await fetch(`${base}/api/chat/sessions`)).json();
    assert.equal(sessions.sessions[0].sessionId, created.sessionId);
    const response = await fetch(`${base}/api/chat/sessions/${created.sessionId}/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "求解" }) });
    const body = await response.text(); assert.equal(response.status, 200); assert.match(body, /event: progress/); assert.match(body, /event: token/); assert.match(body, /event: done/); assert.match(body, /答案/);
    const refreshed = await (await fetch(`${base}/api/chat/sessions`)).json();
    assert.equal(refreshed.sessions[0].title, "求解"); assert.equal(refreshed.sessions[0].preview, "求解");
  } finally { await server.close(); rmSync(root, { recursive: true, force: true }); }
});

test("working-directory API scopes file tools to the selected project and defaults to read-only", async () => {
  const root = mkdtempSync(join(tmpdir(), "mm-chat-workspace-api-")), project = join(root, "project");
  mkdirSync(join(project, "src"), { recursive: true }); mkdirSync(join(project, ".git"));
  writeFileSync(join(project, "src", "index.js"), "export const answer = 42;\n"); writeFileSync(join(project, ".env"), "secret=not-visible");
  const driver = scriptedDriver([fauxAssistantMessage([fauxText("fixture")])], "workspace-http-fixture");
  const store = new WorkbenchStore(join(root, "chat-store"));
  let tools: any[] = [];
  const chat = new ChatSessionManager({ store, workspaceRoot: project, createAgent: (_config, registered) => { tools = registered; return new Agent({ initialState: { model: driver.model, systemPrompt: "fixture", tools: registered }, streamFn: driver.streamFn }); } });
  const server = createWebServer({ host: "127.0.0.1", port: 0, dataRoot: join(root, "data"), workspaceRoot: project, chatSessions: chat });
  const address = await server.listen(), base = `http://${address.host}:${address.port}`;
  try {
    const directories = await (await fetch(`${base}/api/chat/workspace-directories`)).json() as any;
    assert.deepEqual(directories.directories, ["src"]);
    const session = chat.create({ baseUrl: "http://127.0.0.1:1234/v1", model: "fixture", apiKey: "workspace-http-key" });
    const initial = await (await fetch(`${base}/api/chat/sessions/${session.sessionId}/workspace-directory`)).json() as any;
    assert.deepEqual(initial, { workingDirectory: ".", allowWorkspaceWrites: false });
    const invalid = await fetch(`${base}/api/chat/sessions/${session.sessionId}/workspace-directory`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: "../outside", allowWorkspaceWrites: true }) });
    assert.equal(invalid.status, 400);
    const changed = await fetch(`${base}/api/chat/sessions/${session.sessionId}/workspace-directory`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: "src", allowWorkspaceWrites: true }) });
    assert.deepEqual(await changed.json(), { sessionId: session.sessionId, workingDirectory: "src", allowWorkspaceWrites: true });
    const read = await tools.find(tool => tool.name === "workspace_read").execute("read", { path: "index.js" }, new AbortController().signal);
    assert.equal(read.details.content, "export const answer = 42;\n");
    const write = await tools.find(tool => tool.name === "workspace_write").execute("write", { path: "created.js", content: "export const result = 7;\n", expectedSha256: null }, new AbortController().signal);
    assert.equal(write.details.status, "succeeded");
    const validate = await tools.find(tool => tool.name === "workspace_validate").execute("validate", { path: "created.js" }, new AbortController().signal);
    assert.equal(validate.details.status, "succeeded");
    await fetch(`${base}/api/chat/sessions/${session.sessionId}/workspace-directory`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: "src", allowWorkspaceWrites: false }) });
    const denied = await tools.find(tool => tool.name === "workspace_write").execute("write-denied", { path: "denied.js", content: "no", expectedSha256: null }, new AbortController().signal);
    assert.equal(denied.isError, true);
    assert.deepEqual(chat.workingDirectory(session.sessionId), { workingDirectory: "src", allowWorkspaceWrites: false });
    assert.equal(store.getSession(session.sessionId)?.workingDirectory, "src");
    const recovered = new ChatSessionManager({ store, workspaceRoot: project, createAgent() { throw new Error("reading a saved workspace must not create an inference agent"); } });
    const restored = recovered.inspect(session.sessionId); assert.equal(restored.requiresConfig, true); assert.equal(restored.workingDirectory, "src"); assert.equal(restored.allowWorkspaceWrites, false);
  } finally { await server.close(); store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("provider management discovers models offline, keeps keys private, and switches a session across providers", { timeout: 30_000 }, async () => {
  const secret = "fixture-provider-key-secret", modelRequests: Array<{ path: string; authorization?: string }> = [];
  const models = createServer((request, response) => {
    modelRequests.push({ path: request.url ?? "", authorization: request.headers.authorization });
    response.writeHead(200, { "content-type": "application/json" });
    const secondPage = new URL(request.url ?? "/", "http://localhost").searchParams.has("after");
    response.end(JSON.stringify(secondPage ? { data: [{ id: "fixture-model-b" }], has_more: false } : { data: [{ id: "fixture-model-a" }], has_more: true, last_id: "fixture-model-a" }));
  });
  await new Promise<void>(resolve => models.listen(0, "127.0.0.1", resolve));
  const modelAddress = models.address(); assert.ok(modelAddress && typeof modelAddress === "object");
  const driver = scriptedDriver([fauxAssistantMessage([fauxText("切换成功")])], "provider-switch-fixture");
  const chat = new ChatSessionManager({ createAgent: (_config, tools) => new Agent({ initialState: { model: driver.model, systemPrompt: "fixture", tools }, streamFn: driver.streamFn }) });
  const root = mkdtempSync(join(tmpdir(), "mm-chat-providers-http-")), server = createWebServer({ host: "127.0.0.1", port: 0, dataRoot: join(root, "data"), chatSessions: chat });
  const address = await server.listen(), base = `http://${address.host}:${address.port}`;
  try {
    const added = await fetch(`${base}/api/chat/providers`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Fixture API", api: "openai-completions", baseUrl: `http://127.0.0.1:${modelAddress.port}/v1`, apiKey: secret, models: [] }) });
    assert.equal(added.status, 201); const provider = await added.json() as any;
    assert.equal(provider.hasApiKey, true); assert.doesNotMatch(JSON.stringify(provider), new RegExp(secret));
    const found = await fetch(`${base}/api/chat/providers/${provider.id}/discover`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(found.status, 200); const discovered = await found.json() as any;
    assert.deepEqual(discovered.models, ["fixture-model-a", "fixture-model-b"]);
    assert.equal(discovered.defaultModel, "fixture-model-a");
    assert.deepEqual(modelRequests, [
      { path: "/v1/models", authorization: `Bearer ${secret}` },
      { path: "/v1/models?after=fixture-model-a", authorization: `Bearer ${secret}` },
    ]);

    const local = await fetch(`${base}/api/chat/providers`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Local no-auth", api: "openai-completions", baseUrl: "http://127.0.0.1:1234/v1", requiresKey: false, models: ["fixture-local-model"] }) });
    assert.equal(local.status, 201); const noKeyProvider = await local.json() as any;
    const created = await fetch(`${base}/api/chat/sessions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ providerId: provider.id, model: "fixture-model-a" }) });
    assert.equal(created.status, 201); const session = await created.json() as any;
    assert.equal(session.providerName, "Fixture API");
    const changed = await fetch(`${base}/api/chat/sessions/${session.sessionId}/model`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ providerId: noKeyProvider.id, model: "fixture-local-model" }) });
    assert.equal(changed.status, 200); const switched = await changed.json() as any;
    assert.equal(switched.model, "fixture-local-model"); assert.equal(switched.providerName, "Local no-auth");
    const profiles = await (await fetch(`${base}/api/chat/providers`)).text();
    assert.doesNotMatch(profiles, new RegExp(secret));
  } finally {
    await server.close();
    await new Promise<void>((resolve, reject) => models.close(error => error ? reject(error) : resolve()));
    rmSync(root, { recursive: true, force: true });
  }
});

test("model-list preview is read-only, validates its mode, and rejects a changed connection", { timeout: 30_000 }, async () => {
  let requests = 0, inferenceRequests = 0, hold = false, release: (() => void) | undefined, requested: (() => void) | undefined;
  const models = createServer((_request, response) => {
    requests++;
    const send = () => { if (response.writableEnded) return; response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify({ data: [{ id: "model-a" }, { id: "model-b" }] })); };
    if (hold) { release = send; requested?.(); } else send();
  });
  await new Promise<void>(resolve => models.listen(0, "127.0.0.1", resolve));
  const endpoint = models.address(); assert.ok(endpoint && typeof endpoint === "object");
  const root = mkdtempSync(join(tmpdir(), "mm-provider-preview-")), store = new WorkbenchStore(join(root, "workbench"));
  const chat = new ChatSessionManager({ store, createAgent() { inferenceRequests++; throw new Error("preview must not create an inference agent"); } });
  const provider = chat.addProvider({ name: "Preview fixture", api: "openai-completions", baseUrl: `http://127.0.0.1:${endpoint.port}/v1`, apiKey: "preview-secret-only-in-memory", models: [] });
  const server = createWebServer({ host: "127.0.0.1", port: 0, dataRoot: join(root, "data"), chatSessions: chat }), address = await server.listen();
  const url = `http://${address.host}:${address.port}/api/chat/providers/${provider.id}/discover`;
  const preview = (body: unknown) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    const before = store.verify().events, result = await preview({ preview: true });
    assert.equal(result.status, 200); assert.deepEqual(await result.json(), { models: ["model-a", "model-b"] });
    assert.deepEqual(chat.listProviders()[0]?.models, []); assert.equal(chat.listProviders()[0]?.defaultModel, null);
    assert.equal(store.verify().events, before, "preview cannot write the provider catalog or audit chain");
    assert.equal((await preview({ preview: "true" })).status, 400);
    assert.equal((await preview({ unknown: true })).status, 400);
    assert.equal(requests, 1, "invalid preview requests are rejected before contacting the provider");
    chat.updateProvider(provider.id, { models: ["model-b"], defaultModel: "model-b" });
    assert.deepEqual(chat.listProviders()[0]?.models, ["model-b"], "only the explicitly selected model is saved");
    hold = true;
    const contacted = new Promise<void>(resolve => { requested = resolve; });
    const pending = preview({ preview: true }); await contacted;
    chat.updateProvider(provider.id, { apiKey: "replacement-secret-in-memory" }); release!();
    const stale = await pending;
    assert.equal(stale.status, 400); const body = await stale.text();
    assert.match(body, /连接已更改/); assert.doesNotMatch(body, /preview-secret|replacement-secret/);
    assert.deepEqual(chat.listProviders()[0]?.models, ["model-b"]); assert.equal(inferenceRequests, 0);
  } finally {
    release?.(); await server.close(); store.close();
    await new Promise<void>((resolve, reject) => models.close(error => error ? reject(error) : resolve()));
    rmSync(root, { recursive: true, force: true });
  }
});

test("chat client disconnect aborts the underlying Pi Agent and closes the SSE request", { timeout: 30_000 }, async () => {
  const driver = scriptedDriver([], "chat-disconnect-fixture");
  let aborted = false;
  const chat = new ChatSessionManager({ createAgent: (_config, tools) => {
    const agent = new Agent({ initialState: { model: driver.model, systemPrompt: "fixture", tools }, streamFn: driver.streamFn });
    let release!: () => void;
    agent.prompt = async () => new Promise<void>(resolve => { release = resolve; });
    const abort = agent.abort.bind(agent);
    agent.abort = () => { aborted = true; release?.(); abort(); };
    return agent;
  } });
  const root = mkdtempSync(join(tmpdir(), "mm-chat-disconnect-")), server = createWebServer({ host: "127.0.0.1", port: 0, dataRoot: join(root, "data"), chatSessions: chat });
  const address = await server.listen(), base = `http://${address.host}:${address.port}`;
  try {
    const created = await (await fetch(`${base}/api/chat/sessions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ baseUrl: "http://127.0.0.1:1234/v1", model: "fixture", apiKey: "fixture-key" }) })).json();
    const controller = new AbortController();
    const response = await fetch(`${base}/api/chat/sessions/${created.sessionId}/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "等待" }), signal: controller.signal });
    const reader = response.body!.getReader();
    await reader.read();
    controller.abort();
    for (let attempt = 0; attempt < 50 && !aborted; attempt++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(aborted, true);
  } finally { await server.close(); rmSync(root, { recursive: true, force: true }); }
});

test("chat stop endpoint aborts an active generation without exposing credentials", { timeout: 30_000 }, async () => {
  const driver = scriptedDriver([], "chat-stop-fixture"); let aborted = false; let release!: () => void;
  const chat = new ChatSessionManager({ createAgent: (_config, tools) => {
    const agent = new Agent({ initialState: { model: driver.model, systemPrompt: "fixture", tools }, streamFn: driver.streamFn });
    agent.prompt = async () => new Promise<void>(resolve => { release = resolve; });
    const abort = agent.abort.bind(agent); agent.abort = () => { aborted = true; release?.(); abort(); }; return agent;
  } });
  const root = mkdtempSync(join(tmpdir(), "mm-chat-stop-")), server = createWebServer({ host: "127.0.0.1", port: 0, dataRoot: join(root, "data"), chatSessions: chat });
  const address = await server.listen(), base = `http://${address.host}:${address.port}`;
  try {
    const config = { baseUrl: "http://127.0.0.1:1234/v1", model: "fixture", apiKey: "fixture-key" };
    const created = await (await fetch(`${base}/api/chat/sessions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(config) })).json();
    const pending = fetch(`${base}/api/chat/sessions/${created.sessionId}/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "等待停止" }) });
    for (let attempt = 0; attempt < 50 && !chat.inspect(created.sessionId).active; attempt++) await new Promise(resolve => setTimeout(resolve, 5));
    const stopped = await fetch(`${base}/api/chat/sessions/${created.sessionId}/stop`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(stopped.status, 200); assert.equal((await stopped.json()).stopped, true); assert.equal((await pending).status, 200); assert.equal(aborted, true);
  } finally { await server.close(); rmSync(root, { recursive: true, force: true }); }
});

test("chat stream, inspection and persistence redact the session API key from echoed model output", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mm-chat-redaction-")), dataRoot = join(root, "data"), store = new WorkbenchStore(join(dataRoot, "workbench"));
  const driver = scriptedDriver([fauxAssistantMessage([fauxText("echo fixture-api-secret")])], "chat-redaction-fixture");
  const chat = new ChatSessionManager({ store, createAgent: (_config, tools) => new Agent({ initialState: { model: driver.model, systemPrompt: "fixture", tools }, streamFn: driver.streamFn }) });
  const server = createWebServer({ host: "127.0.0.1", port: 0, dataRoot, chatSessions: chat }), address = await server.listen(), base = `http://${address.host}:${address.port}`;
  try {
    const created = await (await fetch(`${base}/api/chat/sessions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ baseUrl: "http://127.0.0.1:1234/v1", model: "fixture-model", apiKey: "fixture-api-secret" }) })).json() as any;
    const response = await fetch(`${base}/api/chat/sessions/${created.sessionId}/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "显示回复" }) });
    const body = await response.text(); assert.match(body, /event: token/); assert.doesNotMatch(body, /fixture-api-secret/);
    const inspected = await (await fetch(`${base}/api/chat/sessions/${created.sessionId}`)).text(); assert.doesNotMatch(inspected, /fixture-api-secret/);
    const messages = JSON.stringify(store.listMessages(created.sessionId)); assert.doesNotMatch(messages, /fixture-api-secret/);
  } finally { await server.close(); store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("chat SSE redacts a session credential even when the model splits it across deltas", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mm-chat-split-secret-")), secret = "split-stream-secret-123456";
  const driver = scriptedDriver([fauxAssistantMessage([fauxText(`safe prefix ${secret} safe suffix`)])], "chat-split-secret-fixture");
  const chat = new ChatSessionManager({ createAgent: (_config, tools) => new Agent({ initialState: { model: driver.model, systemPrompt: "fixture", tools }, streamFn: driver.streamFn }) });
  const server = createWebServer({ host: "127.0.0.1", port: 0, dataRoot: join(root, "data"), chatSessions: chat }), address = await server.listen(), base = `http://${address.host}:${address.port}`;
  try {
    const created = await (await fetch(`${base}/api/chat/sessions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ baseUrl: "http://127.0.0.1:1234/v1", model: "fixture-model", apiKey: secret }) })).json() as any;
    const response = await fetch(`${base}/api/chat/sessions/${created.sessionId}/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "stream safely" }) });
    const body = await response.text();
    assert.match(body, /safe prefix/); assert.match(body, /safe suffix/); assert.doesNotMatch(body, new RegExp(secret));
  } finally { await server.close(); rmSync(root, { recursive: true, force: true }); }
});

test("chat SSE error messages redact session credentials and absolute paths", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "mm-chat-error-redaction-")), driver = scriptedDriver([], "chat-error-redaction-fixture");
  const chat = new ChatSessionManager({ createAgent: (config, tools) => {
    const agent = new Agent({ initialState: { model: driver.model, systemPrompt: "fixture", tools }, streamFn: driver.streamFn });
    agent.prompt = async () => { throw new Error(`failed with ${config.apiKey} at /root/private/provider`); };
    return agent;
  } });
  const server = createWebServer({ host: "127.0.0.1", port: 0, dataRoot: join(root, "data"), chatSessions: chat }), address = await server.listen(), base = `http://${address.host}:${address.port}`;
  try {
    const secret = "fixture-api-error-secret", created = await (await fetch(`${base}/api/chat/sessions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ baseUrl: "http://127.0.0.1:1234/v1", model: "fixture-model", apiKey: secret }) })).json() as any;
    const response = await fetch(`${base}/api/chat/sessions/${created.sessionId}/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "请求失败" }) }), body = await response.text();
    assert.match(body, /event: error/); assert.doesNotMatch(body, /fixture-api-error-secret|\/root\/private\/provider/);
  } finally { await server.close(); rmSync(root, { recursive: true, force: true }); }
});
