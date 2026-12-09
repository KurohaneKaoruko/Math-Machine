import test from "node:test";
import assert from "node:assert/strict";
import { createMathWorkbenchRegistry, WorkbenchToolRegistry } from "../../src/research/workbench-tools.js";
import { WorkbenchStore } from "../../src/storage/workbench-store.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const capability = (id: string, maxInputBytes = 1024) => ({
  schemaVersion: 1 as const, id, version: "1.0.0", description: "fixture", domains: ["fixture"],
  permissions: { network: false, files: [], externalProcess: false }, limits: { maxInputBytes, maxOutputBytes: 1024, timeoutMs: 1000 }, replay: "safe" as const, verificationMethod: "none" as const,
});

test("workbench registry exposes bounded native tools and rejects unknown tools", async () => {
  const registry = new WorkbenchToolRegistry();
  registry.register({ capability: capability("fixture_tool"), parameters: { type: "object", properties: { value: { type: "string" } }, required: ["value"], additionalProperties: false }, async execute(args) { return { echoed: (args as any).value }; } });
  assert.equal(registry.available()[0]?.id, "fixture_tool");
  assert.throws(() => registry.nativeTools(["missing"]), /未配置或未授权/);
  const tool = registry.nativeTools()[0]!;
  const result = await tool.execute("id", { value: "ok" }, new AbortController().signal);
  assert.deepEqual(result.details, { echoed: "ok" });
  const invalid = await tool.execute("id", { value: 4 }, new AbortController().signal);
  assert.equal(invalid.isError, true);
});

test("workbench registry enforces input limits and cancellation without running the handler", async () => {
  let called = false;
  const registry = new WorkbenchToolRegistry().register({ capability: capability("bounded", 4), parameters: { type: "object", properties: { value: { type: "string" } }, required: ["value"], additionalProperties: false }, execute: async () => { called = true; return { ok: true }; } });
  const tool = registry.nativeTools()[0]!;
  const oversized = await tool.execute("id", { value: "too large" }, new AbortController().signal);
  assert.equal(oversized.isError, true); assert.equal(called, false);
  const controller = new AbortController(); controller.abort();
  const cancelled = await tool.execute("id", { value: "ok" }, controller.signal);
  assert.equal(cancelled.isError, true); assert.equal(called, false);
});

test("math tool is registered as an exact-check tool without network permission", () => {
  const math = createMathWorkbenchRegistry();
  assert.deepEqual(math.available()[0]?.permissions, { network: false, files: [], externalProcess: true });
  assert.equal(math.available()[0]?.verificationMethod, "exact-check");
});

test("workbench tool outputs and failures are redacted before reaching the agent", async () => {
  const registry = new WorkbenchToolRegistry().register({ capability: capability("safe_result"), parameters: { type: "object", properties: {}, additionalProperties: false }, async execute() { return { apiKey: "fixture-api-secret", environment: { PRIVATE_TOKEN: "fixture-token-secret" }, note: "/root/internal/file sk-abcdefghijk" }; } });
  const result = await registry.nativeTools()[0]!.execute("id", {}, new AbortController().signal);
  assert.doesNotMatch(JSON.stringify(result), /fixture-api-secret|fixture-token-secret|\/root\/internal\/file|sk-abcdefghijk/);
  const failed = new WorkbenchToolRegistry().register({ capability: capability("safe_error"), parameters: { type: "object", properties: {}, additionalProperties: false }, async execute() { throw new Error("failed at /root/private/tool apiKey=fixture-api-secret"); } });
  const error = await failed.nativeTools()[0]!.execute("id", {}, new AbortController().signal);
  assert.doesNotMatch(JSON.stringify(error), /fixture-api-secret|\/root\/private\/tool/);
});

test("workbench redaction never rewrites the mathematical arguments before execution", async () => {
  const expected = "api_key=mathematical-variable";
  let received = "";
  const registry = new WorkbenchToolRegistry().register({
    capability: capability("preserve_input"),
    parameters: { type: "object", properties: { expression: { type: "string" } }, required: ["expression"], additionalProperties: false },
    async execute(args) { received = (args as any).expression; return { received }; },
  });
  const result = await registry.nativeTools()[0]!.execute("id", { expression: expected }, new AbortController().signal);
  assert.equal(received, expected);
  assert.equal((result.details as any).received, "api_key= [REDACTED]");
});

test("successful registered computation creates auditable evidence for its workbench task", async () => {
  const root = mkdtempSync(join(tmpdir(), "mm-tool-evidence-")), store = new WorkbenchStore(root);
  try {
    const workspace = store.createWorkspace({ title: "工具证据", goal: "验证证据关联" });
    const registry = new WorkbenchToolRegistry().register({
      capability: { ...capability("math_calculate"), verificationMethod: "exact-check" },
      parameters: { type: "object", properties: { expression: { type: "string" } }, required: ["expression"], additionalProperties: false },
      async execute() { return { status: "succeeded", value: "2", verificationState: "computed" }; },
    });
    const result = await registry.nativeTools(undefined, { store, workspaceId: workspace.id, sourceTaskId: "task-evidence" })[0]!.execute("id", { expression: "1+1" }, new AbortController().signal);
    const evidenceId = (result.details as any).evidenceId;
    const evidence = store.getEvidence(evidenceId)!;
    assert.equal(evidence.sourceTaskId, "task-evidence");
    assert.equal(evidence.verificationState, "computed");
    assert.equal((evidence.result as any).value, "2");
    assert.equal(store.verify().events > 0, true);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test("tool timeout aborts the handler and bounds the returned promise", async () => {
  let aborted = false;
  const definition = capability("timeout_tool");
  const registry = new WorkbenchToolRegistry().register({
    capability: { ...definition, limits: { ...definition.limits, timeoutMs: 20 } },
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async execute(_args, signal) { return new Promise(resolve => signal.addEventListener("abort", () => { aborted = true; resolve({ late: true }); }, { once: true })); },
  });
  const start = Date.now(), result = await registry.nativeTools()[0]!.execute("id", {}, new AbortController().signal);
  assert.equal(aborted, true);
  assert.equal(result.isError, true);
  assert.ok(Date.now() - start < 500);
});

test("tool output and tool error use the active store credential registry", async () => {
  const root = mkdtempSync(join(tmpdir(), "mm-tool-dynamic-secret-")), store = new WorkbenchStore(root), secret = "runtime-only-tool-secret";
  try {
    const workspace = store.createWorkspace({ title: "动态凭据", goal: "工具返回清理" }); store.registerSecret(secret);
    const registry = new WorkbenchToolRegistry()
      .register({ capability: capability("dynamic_output"), parameters: { type: "object", properties: {}, additionalProperties: false }, async execute() { return { echoed: secret }; } })
      .register({ capability: capability("dynamic_error"), parameters: { type: "object", properties: {}, additionalProperties: false }, async execute() { throw new Error(`provider echoed ${secret}`); } });
    const context = { store, workspaceId: workspace.id, sourceTaskId: "task-dynamic" };
    const outputs = await Promise.all(registry.nativeTools(undefined, context).map(tool => tool.execute("id", {}, new AbortController().signal)));
    assert.doesNotMatch(JSON.stringify(outputs), new RegExp(secret));
    assert.match(JSON.stringify(outputs), /REDACTED/);
    store.unregisterSecret(secret);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});
