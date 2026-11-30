import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import test from "node:test";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { createProblem } from "../../src/domain/problems.js";
import { parseRecord } from "../../src/domain/schemas.js";
import { parseConfig } from "../../src/runtime/config.js";
import { liveDriver } from "../../src/runtime/provider.js";
import { initializeResearchAuthorization } from "../../src/research/authorization.js";
import { proposeResearchRoute } from "../../src/research/agenda.js";
import { executeResearchTask } from "../../src/research/execution.js";
import { ResearchContextCapacityError } from "../../src/research/context.js";
import { resolveExecutionPolicy } from "../../src/research/policy.js";
import { bindResearchTask, makeResearchTask } from "../../src/research/task-identity.js";
import { ResearchStore } from "../../src/storage/research-store.js";
import { submitCandidate } from "../../src/verification/claims.js";
import { equation } from "../fixtures/problems.js";
import { researchHead, scriptedResearchDriver } from "../fixtures/research.js";

function fixture(maxBytes: number, live = false) {
  const problem = createProblem(equation, "run-capacity"), branch = parseRecord("Branch", { schemaVersion: 1, id: "b", runId: problem.runId, problemId: problem.id, version: 1, assumptions: [], coverage: "pending", validityStatus: "current" });
  const store = new ResearchStore(mkdtempSync(join(tmpdir(), "mm-research-capacity-"))), head = researchHead(problem.runId); head.rootProblemId = problem.id; head.currentEpochId = "e1"; head.lifecycle = "running";
  store.initialize(head, [{ kind: "problem", id: problem.id, data: problem }, { kind: "branch", id: branch.id, data: branch }]);
  const provider = live ? { mode: "live", provider: "openai", model: "gpt-5-mini", apiKeyEnv: "LOOPBACK_KEY", maxOutputTokens: 64, timeoutMs: 1000 } : { mode: "mock" };
  initializeResearchAuthorization(store, resolveExecutionPolicy(parseConfig({ schemaVersion: 1, runRoot: "runs", provider, execution: { allowUnboundedSpend: live, context: { maxBytes } } }), "research"));
  const route = proposeResearchRoute(store, { problemId: problem.id, branchId: "b", goal: "完整原目标", method: "direct", parameters: {}, assumptions: [], dependsOn: [], reason: "容量验收", obligation: problem.goal.obligations[0], sourceRefs: [] }).result.route;
  const identity = { epochId: "e1", routeId: route.id, planRevision: "plan", nodeKey: "solver" }, task = makeResearchTask(problem.runId, problem, "solver", branch, identity);
  store.transact("capacity_fixture", {}, tx => { tx.put("epoch", "e1", { id: "e1", runId: problem.runId, problemId: problem.id, branchId: "b", routeId: route.id, phase: "executing" }, 0); tx.put("task", task.id, task, 0); bindResearchTask(tx, task, identity); });
  return { store, task, problem };
}
test("complete accumulated Pi requests stop before dispatch and continue in a fresh bounded task with actual public evidence and candidates", async () => {
  const { store, task, problem } = fixture(50000); let dispatched = 0; const inputs: any[] = [], taskIds: string[] = [];
  const candidate = { statement: "公开候选；容量接续不会删除", derivation: ["公开因式分解推导"], conditions: [], scope: "original_goal", kind: "candidate", evidenceIds: [], dependsOn: [], values: [{ kind: "integer", value: "1" }] };
  const calculate = (value: string) => fauxToolCall("math_calculate", { problemId: problem.id, branchId: "b", request: { operation: "evaluate", expression: { kind: "integer", value } } });
  try {
    const result = await executeResearchTask(store, task, { driverFactory: (current, context) => {
      inputs.push(context); taskIds.push(current.id);
      const driver = scriptedResearchDriver(current.id === task.id ? [
        fauxAssistantMessage([fauxText("x".repeat(15000)), calculate("1")], { stopReason: "toolUse" }),
        fauxAssistantMessage([fauxText("y".repeat(15000)), calculate("2"), fauxToolCall("submit_candidate", candidate)], { stopReason: "toolUse" }),
        fauxAssistantMessage([fauxText("MUST_NOT_BE_DISPATCHED")]),
      ] : [fauxAssistantMessage([fauxToolCall("submit_candidate", { ...candidate, statement: "以新的任务身份提交并保留旧公开候选", evidenceIds: context.evidence.map(value => value.id) })], { stopReason: "toolUse" }), fauxAssistantMessage([fauxText('{"submitted":true}')])], `capacity-${inputs.length}`);
      const original = driver.streamFn; driver.streamFn = (...args) => { dispatched++; return original(...args); }; return driver;
    } }, (payload, submittingTask) => submitCandidate(store, submittingTask, payload));
    assert.equal(inputs.length, 2); assert.notEqual(taskIds[0], taskIds[1]); assert.equal(result!.taskId, taskIds[1]);
    assert.equal(inputs[1].evidence.length, 2); assert.equal(inputs[1].claims.length, 1); assert.ok(!JSON.stringify(inputs[1]).includes("x".repeat(100)));
    assert.equal(dispatched, 4); assert.equal(store.usage("global", problem.runId).modelRequests, 4); assert.equal(store.usage("global", problem.runId).toolExecutions, 2);
    assert.equal(store.list({ kind: "evidence" }).length, 2); assert.equal(store.list({ kind: "claim" }).length, 2); assert.equal(store.list({ kind: "blocker" }).length, 0);
    const original = store.get("task", task.id)!.data, next = store.get("task", taskIds[1]!)!.data;
    assert.equal(original.executionStatus, "failed"); assert.equal(next.executionStatus, "succeeded"); assert.equal(original.outputIds.length, 1); assert.equal(next.outputIds.length, 1);
    assert.ok(store.list({ kind: "attempt" }).filter(record => record.data.kind === "model").every(record => record.data.parameters.payloadBytes <= 50000)); store.audit();
  } finally { store.close(); }
});
test("the actual serialized HTTP request includes tool schemas and is refused before network intent or loopback dispatch", async () => {
  let http = 0;
  const server = createServer((_request, response) => { http++; response.writeHead(401); response.end("not a live model"); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve)); const address = server.address() as { port: number };
  const { store, task } = fixture(12000, true);
  try {
    await assert.rejects(executeResearchTask(store, task, { driverFactory: () => liveDriver({ provider: "openai", model: "gpt-5-mini", apiKeyEnv: "LOOPBACK_KEY", maxOutputTokens: 64, timeoutMs: 1000 }, { LOOPBACK_KEY: "fake-loopback-only" }, { fetch: (_url, init) => fetch(`http://127.0.0.1:${address.port}/responses`, init) }) }, () => {}), error => error instanceof ResearchContextCapacityError && error.minimal && error.bytes > error.limit);
    assert.equal(http, 0); assert.equal(store.list({ kind: "attempt" }).length, 0); assert.equal(store.list({ kind: "reservation" }).length, 0); assert.equal(store.list({ kind: "blocker" }).length, 1); store.audit();
  } finally { store.close(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
test("optional memory filling the initial envelope is dropped before declaring a minimal-context resource blocker", async () => {
  const { store, task, problem } = fixture(36000); const contexts: any[] = []; let calls = 0;
  try {
    const routeId = store.list({ kind: "route" })[0]!.id;
    store.transact("optional_context_fixture", {}, tx => tx.put("note", "large-optional", { schemaVersion: 1, id: "large-optional", runId: task.runId, problemId: task.problemId, branchId: task.branchId, routeId, epochId: "e1", authorTaskId: task.id, category: "failure", summary: "optional-history-".repeat(1250), scope: "历史索引", sourceRefs: [], validityGeneration: 0, createdAt: new Date(0).toISOString() }));
    await executeResearchTask(store, task, { driverFactory: (_task, context) => {
      contexts.push(context); const driver = scriptedResearchDriver([fauxAssistantMessage([fauxToolCall("submit_candidate", { statement: "公开候选", derivation: [], conditions: [], scope: "original_goal", kind: "candidate", evidenceIds: [], dependsOn: [] })], { stopReason: "toolUse" }), fauxAssistantMessage([fauxText('{"submitted":true}')])], `optional-capacity-${contexts.length}`);
      const stream = driver.streamFn; driver.streamFn = (...args) => { calls++; return stream(...args); }; return driver;
    } }, (payload, actual) => submitCandidate(store, actual, payload));
    assert.equal(contexts.length, 2); assert.ok(contexts[0].research.notes.length); assert.equal(contexts[1].research.notes.length, 0);
    assert.equal(calls, 2); assert.equal(store.usage("global", problem.runId).modelRequests, 2); assert.equal(store.list({ kind: "blocker" }).length, 0); store.audit();
  } finally { store.close(); }
});
