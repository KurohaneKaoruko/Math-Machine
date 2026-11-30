import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fauxAssistantMessage, fauxToolCall, fauxText } from "@earendil-works/pi-ai";
import { RunStore } from "../../src/storage/store.js";
import { mathRegistry } from "../../src/tools/registry.js";
import { executeRole, scriptedDriver } from "../../src/agents/runner.js";

test("native Pi math tool persists actual evidence and rejects permissions, branch crossing and unavailable extensions", async () => {
  const store = new RunStore(mkdtempSync(join(tmpdir(), "mm-registry-")));
  store.initialize({ attempts: [], evidence: [], artifacts: [] });
  const registry = mathRegistry(store);
  const scope = { runId: "run", taskId: "task", problemId: "problem", branchId: "branch", assumptions: [], seed: 1, allowedTools: ["math_calculate"] };
  const args = { problemId: "problem", branchId: "branch", request: { operation: "evaluate", expression: { kind: "integer", value: "42" } } };
  await assert.rejects(registry.execute("lean", args, scope), /Unavailable/);
  await assert.rejects(registry.execute("math_calculate", args, { ...scope, allowedTools: [] }), /permission/);
  await assert.rejects(registry.execute("math_calculate", { ...args, branchId: "foreign" }, scope), /Cross-branch/);
  const result = await executeRole({ role: "solver", taskId: "task", context: {}, systemPrompt: "Test", tools: registry.nativeTools(scope), driver: scriptedDriver([fauxAssistantMessage([fauxToolCall("math_calculate", args)], { stopReason: "toolUse" }), fauxAssistantMessage([fauxText('{"done":true}')])], "registry-mock") });
  assert.deepEqual(result.output, { done: true }); assert.equal(store.snapshot().attempts.length, 1); assert.equal(store.snapshot().evidence[0].result.display, "42");
  await assert.rejects(registry.execute("math_calculate", { ...args, request: { operation: "evaluate", expression: { kind: "symbol", name: "x" } } }, scope), /failed/);
  assert.equal(store.snapshot().attempts[1].executionStatus, "failed"); store.verify(); store.close();
});
