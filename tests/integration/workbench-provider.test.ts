import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { Agent, type AgentTool } from "@earendil-works/pi-agent-core";
import { createWorkbenchAgent } from "../../src/agents/workbench-agent.js";

type FixtureRequest = { path: string; authorization: string | undefined; headers: Record<string, string | undefined>; body: any };

async function fixture(handler: (request: FixtureRequest, response: ServerResponse) => void) {
  const requests: FixtureRequest[] = [];
  const server: Server = createServer((request, response) => {
    void readRequest(request).then(value => {
      requests.push(value);
      try { handler(value, response); }
      catch (error) { response.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) })); }
    }, () => { response.writeHead(400).end(); });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  return { baseUrl: `http://127.0.0.1:${address.port}/v1`, requests, close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())) };
}

async function readRequest(request: IncomingMessage): Promise<FixtureRequest> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return { path: request.url ?? "", authorization: request.headers.authorization, headers: request.headers as Record<string, string | undefined>, body: JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") };
}

function sse(response: ServerResponse, frames: unknown[]) {
  response.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", connection: "keep-alive" });
  for (const frame of frames) response.write(`data: ${JSON.stringify(frame)}\n\n`);
  response.end("data: [DONE]\n\n");
}

const localConfig = (baseUrl: string, model: string, protocol: "responses" | "chat-completions" = "responses") => ({ baseUrl, model, apiKey: "fixture-provider-key", maxOutputTokens: 128, protocol });

test("Responses adapter streams for an arbitrary configured model without catalog lookup", { timeout: 30_000 }, async () => {
  const service = await fixture(({ path, body, authorization }, response) => {
    assert.equal(path, "/v1/responses"); assert.equal(authorization, "Bearer fixture-provider-key");
    assert.equal(body.model, "vendor/arbitrary-math-model"); assert.equal(body.max_output_tokens, 128); assert.equal(body.store, false);
    sse(response, [
      { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: "本地流式" },
      { type: "response.output_item.done", output_index: 0, item: { id: "msg_local", type: "message", role: "assistant", content: [{ type: "output_text", text: "本地流式回复" }] } },
      { type: "response.completed", response: { id: "resp_local", status: "completed", output: [{ id: "msg_local", type: "message", role: "assistant", content: [{ type: "output_text", text: "本地流式回复" }] }], usage: { input_tokens: 2, output_tokens: 3, total_tokens: 5 } } },
    ]);
  });
  try {
    const agent = createWorkbenchAgent(localConfig(service.baseUrl, "vendor/arbitrary-math-model"), []);
    await agent.prompt("离线 provider fixture");
    const assistant = [...agent.state.messages].reverse().find(message => message.role === "assistant") as any;
    assert.equal(assistant.content.filter((part: any) => part.type === "text").map((part: any) => part.text).join(""), "本地流式回复");
    assert.equal(service.requests.length, 1);
  } finally { await service.close(); }
});

test("Chat Completions adapter streams tool calls and a follow-up response", { timeout: 30_000 }, async () => {
  const service = await fixture((_request, response) => {
    if (service.requests.length === 1) {
      sse(response, [
        { id: "chat_fixture", object: "chat.completion.chunk", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_fixture", type: "function", function: { name: "fixture_tool", arguments: "{\"value\":\"ok\"}" } }] }, finish_reason: null }] },
        { id: "chat_fixture", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
      ]);
    } else {
      sse(response, [
        { id: "chat_fixture_2", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "工具已完成" }, finish_reason: null }] },
        { id: "chat_fixture_2", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      ]);
    }
  });
  const calls: unknown[] = [];
  const tool = {
    name: "fixture_tool", label: "Fixture tool", description: "Local test tool",
    parameters: { type: "object", properties: { value: { type: "string" } }, required: ["value"], additionalProperties: false },
    async execute(_id: string, args: unknown) { calls.push(args); return { content: [{ type: "text", text: "fixture result" }] }; },
  } as AgentTool<any>;
  try {
    const agent = createWorkbenchAgent(localConfig(service.baseUrl, "vendor/custom-chat", "chat-completions"), [tool]);
    await agent.prompt("调用本地工具");
    const assistantTexts = agent.state.messages.filter(message => message.role === "assistant").flatMap((message: any) => message.content.filter((part: any) => part.type === "text").map((part: any) => part.text));
    assert.ok(assistantTexts.includes("工具已完成")); assert.deepEqual(calls, [{ value: "ok" }]); assert.equal(service.requests.length, 2);
    assert.equal(service.requests[0]!.path, "/v1/chat/completions"); assert.equal(service.requests[0]!.body.model, "vendor/custom-chat");
    assert.equal(service.requests[0]!.body.max_tokens, 128); assert.equal(service.requests[1]!.body.messages.some((message: any) => message.role === "tool"), true);
  } finally { await service.close(); }
});

test("explicit no-key OpenAI-compatible local servers work without persisting a credential", { timeout: 30_000 }, async () => {
  const service = await fixture(({ path, authorization, body }, response) => {
    assert.equal(path, "/v1/chat/completions");
    assert.equal(authorization, "Bearer math-machine-local-no-auth");
    assert.equal(body.model, "local-fixture-model");
    sse(response, [
      { id: "local_fixture", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "本地模型可用" }, finish_reason: null }] },
      { id: "local_fixture", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    ]);
  });
  try {
    const agent = createWorkbenchAgent({ baseUrl: service.baseUrl, model: "local-fixture-model", apiKey: "", maxOutputTokens: 128, api: "openai-completions" }, []);
    await agent.prompt("离线本地模型");
    const assistant = [...agent.state.messages].reverse().find(message => message.role === "assistant") as any;
    assert.equal(assistant.content.filter((part: any) => part.type === "text").map((part: any) => part.text).join(""), "本地模型可用");
    assert.equal(service.requests.length, 1);
  } finally { await service.close(); }
});

test("configured provider failures remain explicit errors without fallback", { timeout: 30_000 }, async () => {
  const service = await fixture((_request, response) => { response.writeHead(401, { "content-type": "application/json" }); response.end(JSON.stringify({ error: { message: "fixture unauthorized", type: "authentication_error" } })); });
  try {
    const agent = createWorkbenchAgent(localConfig(service.baseUrl, "vendor/error-model"), []);
    await agent.prompt("trigger local error");
    const assistant = [...agent.state.messages].reverse().find(message => message.role === "assistant") as any;
    assert.equal(assistant.stopReason, "error"); assert.equal(service.requests.length, 1);
    assert.doesNotMatch(JSON.stringify(agent.state.messages), /fixture-provider-key/);
  } finally { await service.close(); }
});

test("Anthropic Messages adapter uses its native endpoint, auth header, and stream events", { timeout: 30_000 }, async () => {
  const service = await fixture(({ path, headers, body }, response) => {
    assert.match(path, /^\/v1\/messages(?:\?|$)/); assert.equal(headers["x-api-key"], "fixture-anthropic-key");
    assert.equal(body.model, "claude-fixture"); assert.equal(body.max_tokens, 128);
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const [event, data] of [
      ["message_start", { type: "message_start", message: { id: "msg_fixture", type: "message", role: "assistant", model: "claude-fixture", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 2, output_tokens: 0 } } }],
      ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
      ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Anthropic fixture" } }],
      ["content_block_stop", { type: "content_block_stop", index: 0 }],
      ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 2 } }],
      ["message_stop", { type: "message_stop" }],
    ] as const) response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    response.end();
  });
  try {
    const agent = createWorkbenchAgent({ ...localConfig(service.baseUrl.replace(/\/v1$/, ""), "claude-fixture"), apiKey: "fixture-anthropic-key", api: "anthropic-messages" }, []);
    await agent.prompt("本地协议 fixture");
    const assistant = [...agent.state.messages].reverse().find(message => message.role === "assistant") as any;
    assert.equal(assistant.content.filter((part: any) => part.type === "text").map((part: any) => part.text).join(""), "Anthropic fixture");
    assert.equal(service.requests.length, 1);
  } finally { await service.close(); }
});

test("Gemini adapter uses the Generative Language API and accepts native streaming chunks", { timeout: 30_000 }, async () => {
  const service = await fixture(({ path, headers, body }, response) => {
    assert.match(path, /\/v1beta\/models\/gemini-fixture:streamGenerateContent\?alt=sse/);
    assert.equal(headers["x-goog-api-key"], "fixture-google-key"); assert.ok(Array.isArray(body.contents));
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(`data: ${JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: "Gemini fixture" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 2, candidatesTokenCount: 2, totalTokenCount: 4 } })}\n\n`);
  });
  try {
    const agent = createWorkbenchAgent({ ...localConfig(service.baseUrl.replace(/\/v1$/, "/v1beta"), "gemini-fixture"), apiKey: "fixture-google-key", api: "google-generative-ai" }, []);
    await agent.prompt("本地协议 fixture");
    const assistant = [...agent.state.messages].reverse().find(message => message.role === "assistant") as any;
    assert.equal(assistant.content.filter((part: any) => part.type === "text").map((part: any) => part.text).join(""), "Gemini fixture");
    assert.equal(service.requests.length, 1);
  } finally { await service.close(); }
});

test("Mistral adapter builds its versioned endpoint from a host-level base URL", { timeout: 30_000 }, async () => {
  const service = await fixture(({ path, authorization, body }, response) => {
    assert.equal(path, "/v1/chat/completions"); assert.equal(authorization, "Bearer fixture-mistral-key"); assert.equal(body.model, "mistral-fixture");
    sse(response, [
      { id: "mistral_fixture", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "Mistral fixture" }, finish_reason: null }] },
      { id: "mistral_fixture", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    ]);
  });
  try {
    const agent = createWorkbenchAgent({ ...localConfig(service.baseUrl.replace(/\/v1$/, ""), "mistral-fixture"), apiKey: "fixture-mistral-key", api: "mistral-conversations" }, []);
    await agent.prompt("本地协议 fixture");
    const assistant = [...agent.state.messages].reverse().find(message => message.role === "assistant") as any;
    assert.equal(assistant.content.filter((part: any) => part.type === "text").map((part: any) => part.text).join(""), "Mistral fixture");
    assert.equal(service.requests.length, 1);
  } finally { await service.close(); }
});
