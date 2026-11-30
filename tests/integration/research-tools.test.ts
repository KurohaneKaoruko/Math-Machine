import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { executeRole, scriptedDriver } from "../../src/agents/runner.js";
import { createProblem } from "../../src/domain/problems.js";
import { parseConfig } from "../../src/runtime/config.js";
import { ResearchStore } from "../../src/storage/research-store.js";
import { domainMetadataId } from "../../src/storage/domain-repository.js";
import { initializeResearchAuthorization } from "../../src/research/authorization.js";
import { resolveExecutionPolicy } from "../../src/research/policy.js";
import { mathRegistry, type ToolScope } from "../../src/tools/registry.js";
import { makeTask } from "../../src/workflow/tasks.js";
import { submitCandidate } from "../../src/verification/claims.js";
import { researchHead } from "../fixtures/research.js";
import { equation } from "../fixtures/problems.js";

function toolResult(value: unknown): { evidenceId: string; reused: boolean } {
  assert.ok(value && typeof value === "object" && "evidenceId" in value && typeof value.evidenceId === "string" && "reused" in value && typeof value.reused === "boolean");
  return { evidenceId: value.evidenceId, reused: value.reused };
}

function fixture() {
  const problem = createProblem(equation, "run-tools"), branch = { id: "b", runId: problem.runId, problemId: problem.id, assumptions: [], validityStatus: "current", coverage: "pending" };
  const task = makeTask({ runId: problem.runId, problems: [problem] }, "solver", branch, "solve", "plan-e1");
  const store = new ResearchStore(mkdtempSync(join(tmpdir(), "mm-research-tools-")));
  const head = researchHead(problem.runId); head.rootProblemId = problem.id; head.currentEpochId = "e1"; head.lifecycle = "running";
  store.initialize(head, [{ kind: "problem", id: problem.id, data: problem }, { kind: "branch", id: branch.id, data: branch }, { kind: "task", id: task.id, data: task }]);
  initializeResearchAuthorization(store, resolveExecutionPolicy(parseConfig({ schemaVersion: 1, runRoot: "runs", provider: { mode: "mock" } }), "research"));
  store.transact("epochs", {}, tx => {
    for (const id of ["e1", "e2"]) tx.put("epoch", id, { runId: problem.runId, branchId: branch.id, phase: "created" });
  });
  const scope: ToolScope = { runId: problem.runId, problemId: problem.id, taskId: task.id, branchId: branch.id, epochId: "e1", assumptions: [], seed: 1, allowedTools: ["math_calculate"] };
  const args = { problemId: problem.id, branchId: branch.id, request: { operation: "evaluate", expression: { kind: "integer", value: "42" } } };
  return { store, problem, branch, task, scope, args };
}
test("Pi invokes an actual math worker once; a later epoch and reopened repository reuse committed evidence", async () => {
  const { store, problem, branch, task, scope, args } = fixture(); const directory = store.directory;
  let evidenceId: string;
  try {
    const registry = mathRegistry(store);
    const role = await executeRole({ role: "solver", taskId: task.id, systemPrompt: "离线工具契约测试", context: {}, tools: registry.nativeTools(scope), driver: scriptedDriver([fauxAssistantMessage([fauxToolCall("math_calculate", args)], { stopReason: "toolUse" }), fauxAssistantMessage([fauxText('{"done":true}')])], "research-tools") });
    assert.deepEqual(role.output, { done: true }); assert.ok(role.events.includes("tool_execution_start"));
    const evidence = store.list({ kind: "evidence" })[0]!.data; evidenceId = evidence.id;
    assert.equal(evidence.result.display, "42"); assert.equal(evidence.verificationMethod, "none");
    const nextTask = makeTask({ runId: problem.runId, problems: [problem] }, "solver", branch, "solve", "plan-e2");
    store.transact("next_epoch", {}, tx => { tx.put("epoch", "e1", { ...tx.get("epoch", "e1")!.data, phase: "completed" }); tx.head.currentEpochId = "e2"; tx.put("task", nextTask.id, nextTask, 0); });
    const repeated = toolResult(await registry.execute("math_calculate", args, { ...scope, taskId: nextTask.id, epochId: "e2" }));
    assert.equal(repeated.reused, true); assert.equal(repeated.evidenceId, evidenceId);
    assert.equal(store.usage("global", problem.runId).toolExecutions, 1); assert.equal(store.usage("epoch", "e2").toolExecutions, 0);
    assert.equal(store.list({ kind: "attempt" }).length, 1); store.audit();
  } finally { store.close(); }
  const reopened = new ResearchStore(directory);
  try {
    const repeated = toolResult(await mathRegistry(reopened).execute("math_calculate", args, { ...scope, epochId: "e2" }));
    assert.equal(repeated.evidenceId, evidenceId!); assert.equal(repeated.reused, true);
    assert.equal(reopened.usage("global", problem.runId).toolExecutions, 1); reopened.audit();
  } finally { reopened.close(); }
});
test("stale evidence cannot be submitted or reused and does not delete old results", async () => {
  const { store, task, scope, args } = fixture();
  try {
    const registry = mathRegistry(store), first = toolResult(await registry.execute("math_calculate", args, scope));
    store.transact("invalidate_evidence", {}, tx => { const evidence = tx.get("evidence", first.evidenceId)!; tx.put("evidence", evidence.id, { ...evidence.data, validityStatus: "stale" }, evidence.revision); });
    assert.throws(() => submitCandidate(store, task, { statement: "不应接受旧证据", derivation: ["测试"], conditions: [], scope: "original_goal", kind: "candidate", evidenceIds: [first.evidenceId], dependsOn: [] }), /evidence/);
    const second = toolResult(await registry.execute("math_calculate", args, scope));
    assert.equal(second.reused, false); assert.notEqual(second.evidenceId, first.evidenceId);
    assert.equal(store.get("evidence", first.evidenceId)!.data.validityStatus, "stale");
    assert.equal(store.list({ kind: "attempt" }).length, 2); store.audit();
  } finally { store.close(); }
});
test("invalid cache references and corrupt artifact bytes fail closed without another worker execution", async () => {
  for (const defect of ["reference", "artifact"] as const) {
    const { store, scope, args } = fixture();
    try {
      const registry = mathRegistry(store), first = toolResult(await registry.execute("math_calculate", args, scope));
      if (defect === "reference") store.transact("bad_reference_fixture", {}, tx => { const cache = store.list({ kind: "cache" })[0]!; tx.put("cache", cache.id, { ...cache.data, evidenceId: "missing" }, cache.revision); });
      else writeFileSync(join(store.directory, store.get("evidence", first.evidenceId)!.data.artifactPath), "corrupt");
      await assert.rejects(registry.execute("math_calculate", args, scope), /reference|artifact|digest/i);
      assert.equal(store.list({ kind: "attempt" }).length, 1);
    } finally { store.close(); }
  }
});
test("cross-scope, stale tasks and forged permissions are rejected before dispatch", async () => {
  const { store, scope, args } = fixture();
  try {
    const registry = mathRegistry(store);
    await assert.rejects(registry.execute("math_calculate", args, { ...scope, allowedTools: [] }), /permission/);
    await assert.rejects(registry.execute("math_calculate", { ...args, branchId: "foreign" }, scope), /Cross-branch/);
    await assert.rejects(registry.execute("math_calculate", args, { ...scope, assumptions: ["x>0"] }), /scope/);
    await assert.rejects(registry.execute("math_calculate", args, { ...scope, epochId: "missing" }), /epoch/);
    store.transact("revoke", {}, tx => { const task = tx.get("task", scope.taskId)!; tx.put("task", task.id, { ...task.data, allowedTools: [] }, task.revision); });
    await assert.rejects(registry.execute("math_calculate", args, scope), /scope/);
    store.transact("stale", {}, tx => { const task = tx.get("task", scope.taskId)!; tx.put("task", task.id, { ...task.data, allowedTools: ["math_calculate"] }, task.revision); tx.put("scope_status", domainMetadataId("staleTask", task.id), { value: true }); });
    await assert.rejects(registry.execute("math_calculate", args, scope), /scope/);
    assert.equal(store.list({ kind: "attempt" }).length, 0); assert.equal(store.usage("global", scope.runId).toolExecutions, 0);
  } finally { store.close(); }
});
test("actual failed worker output consumes one execution but creates no valid evidence", async () => {
  const { store, scope, args } = fixture();
  try {
    await assert.rejects(mathRegistry(store).execute("math_calculate", { ...args, request: { operation: "evaluate", expression: { kind: "symbol", name: "x" } } }, scope), /failed/);
    assert.equal(store.list({ kind: "attempt" })[0]!.data.executionStatus, "failed");
    assert.equal(store.list({ kind: "evidence" }).length, 0); assert.equal(store.usage("global", scope.runId).toolExecutions, 1); store.audit();
  } finally { store.close(); }
});
