import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { createProblem } from "../../src/domain/problems.js";
import { parseRecord, type Role } from "../../src/domain/schemas.js";
import { parseConfig } from "../../src/runtime/config.js";
import { initializeResearchAuthorization } from "../../src/research/authorization.js";
import { proposeResearchRoute } from "../../src/research/agenda.js";
import { executeResearchTask } from "../../src/research/execution.js";
import { resolveExecutionPolicy } from "../../src/research/policy.js";
import { publicReference } from "../../src/research/references.js";
import { executeResearchRead } from "../../src/research/read.js";
import { makeResearchTask, bindResearchTask } from "../../src/research/task-identity.js";
import { ResearchStore } from "../../src/storage/research-store.js";
import { mathRegistry } from "../../src/tools/registry.js";
import { equation } from "../fixtures/problems.js";
import { researchHead, scriptedResearchDriver } from "../fixtures/research.js";

function fixture(context: Record<string, number> = {}, denied = false) {
  const problem = createProblem(equation, "run-read"), branch = parseRecord("Branch", { schemaVersion: 1, id: "b", version: 1, runId: problem.runId, problemId: problem.id, assumptions: [], coverage: "pending", validityStatus: "current" });
  const store = new ResearchStore(mkdtempSync(join(tmpdir(), "mm-research-read-"))), head = researchHead(problem.runId); head.rootProblemId = problem.id; head.currentEpochId = "e1"; head.lifecycle = "running";
  store.initialize(head, [{ kind: "problem", id: problem.id, data: problem }, { kind: "branch", id: "b", data: branch }]);
  const config = parseConfig({ schemaVersion: 1, runRoot: "runs", provider: { mode: "mock" }, execution: { context }, ...(denied ? { permissions: { orchestrator: ["math_calculate"], solver: ["math_calculate"], skeptic: ["math_calculate"], verifier: ["math_calculate"] } } : {}) });
  initializeResearchAuthorization(store, resolveExecutionPolicy(config, "research"));
  store.transact("read_config_fixture", {}, tx => tx.put("configuration", "configuration", { config }));
  const route = proposeResearchRoute(store, { problemId: problem.id, branchId: "b", goal: "原目标", method: "direct", parameters: {}, assumptions: [], dependsOn: [], reason: "读取公开来源", obligation: problem.goal.obligations[0], sourceRefs: [] }).result.route;
  store.transact("read_epoch_fixture", {}, tx => tx.put("epoch", "e1", { id: "e1", runId: problem.runId, problemId: problem.id, branchId: "b", routeId: route.id, phase: "executing" }, 0));
  const make = (role: Role) => {
    const identity = { epochId: "e1", routeId: route.id, planRevision: `plan-${role}`, nodeKey: role }, task = makeResearchTask(problem.runId, problem, role, branch, identity);
    store.transact("read_task_fixture", {}, tx => { tx.put("task", task.id, task, 0); bindResearchTask(tx, task, identity); });
    return { task, scope: { runId: problem.runId, problemId: problem.id, branchId: "b", taskId: task.id, assumptions: [], seed: 1, epochId: "e1", validityGeneration: 0, allowedTools: task.allowedTools } };
  };
  const ref = (kind: "problem" | "branch" | "route" | "note", id: string) => store.readView(view => publicReference({ head: view.head(), get: view.get }, kind, id));
  return { store, problem, branch, route, make, ref };
}
test("four independent real Pi role loops call the native public reader without creating mathematical evidence or worker attempts", async () => {
  const { store, problem, make, ref } = fixture(); const instances = new Set<string>();
  try {
    for (const role of ["orchestrator", "solver", "skeptic", "verifier"] as const) {
      const { task } = make(role), name = role === "orchestrator" ? "submit_plan" : role === "solver" ? "submit_candidate" : "submit_review";
      const payload: any = role === "orchestrator" ? { reason: "读取原目标后的有界计划", nodes: [{ key: "solve", role: "solver", goal: "公开推导", dependsOn: [], inputEvidenceIds: [], allowedTools: ["research_read"], expectedOutput: "候选" }] } : role === "solver" ? { statement: "公开候选", derivation: [], conditions: [], scope: "original_goal", kind: "candidate", dependsOn: [], evidenceIds: [] } : { claimId: "candidate-fixture", verdict: "inconclusive", checkedObligations: [], gaps: ["无可执行证书"], suggestions: [], counterexampleEvidenceIds: [] };
      const result = await executeResearchTask(store, task, { driverFactory: () => scriptedResearchDriver([
        fauxAssistantMessage([fauxToolCall("research_read", { problemId: problem.id, branchId: "b", query: { references: [ref("problem", problem.id)] } })], { stopReason: "toolUse" }),
        fauxAssistantMessage([fauxToolCall(name, payload)], { stopReason: "toolUse" }), fauxAssistantMessage([fauxText('{"submitted":true}')]),
      ], `native-read-${role}`) }, () => ({ id: "public-submission-fixture" }));
      instances.add(result!.instanceId);
    }
    assert.equal(instances.size, 4); assert.equal(store.usage("global", problem.runId).toolExecutions, 4);
    assert.equal(store.list({ kind: "evidence" }).length, 0); assert.ok(store.list({ kind: "attempt" }).every(record => record.data.kind === "model"));
    const activities = store.list({ kind: "scope_status", limit: 128 }).filter(record => record.data.category === "research_read"); assert.equal(activities.length, 4); assert.ok(activities.every(record => record.data.status === "succeeded")); store.audit();
  } finally { store.close(); }
});
test("reader rejects arbitrary paths/SQL, cross-branch references, untrusted cursors, role kinds and excess calls or page size", async () => {
  const { store, problem, make, ref } = fixture({ maxReadsPerTask: 2, readLimit: 2 });
  const { scope } = make("orchestrator"), registry = mathRegistry(store), base = { problemId: problem.id, branchId: "b" };
  try {
    for (const query of [{ path: "/etc/passwd" }, { sql: "SELECT * FROM records" }, { kind: "authorization", limit: 1 }, { kind: "claim", limit: 51 }]) await assert.rejects(registry.execute("research_read", { ...base, query }, scope), /Invalid research_read/);
    await assert.rejects(registry.execute("research_read", { ...base, branchId: "other", query: { references: [ref("problem", problem.id)] } }, scope), /Cross-branch/);
    store.transact("foreign_note_fixture", {}, tx => tx.put("note", "foreign", { runId: problem.runId, problemId: problem.id, branchId: "foreign", summary: "不得读取", sourceRefs: [] }));
    await assert.rejects(registry.execute("research_read", { ...base, query: { references: [ref("note", "foreign")] } }, scope), /cross-scope/);
    await assert.rejects(registry.execute("research_read", { ...base, query: { kind: "claim", limit: 1, cursor: "not-a-cursor" } }, scope), /cursor/i);
    await assert.rejects(registry.execute("research_read", { ...base, query: { kind: "claim", limit: 1 } }, scope), /calls\/page\/bytes/);
    const verifier = make("verifier"); await assert.rejects(registry.execute("research_read", { ...base, query: { references: [ref("route", store.list({ kind: "route" })[0]!.id)] } }, verifier.scope), /whitelist/);
    assert.equal(store.usage("global", problem.runId).toolExecutions, 2); assert.equal(store.list({ kind: "evidence" }).length, 0); store.audit();
  } finally { store.close(); }
});
test("pagination is stable and bounded, permissions are explicit, and oversized or timed-out reads return no partial data", async () => {
  const { store, problem, make, ref } = fixture({ maxBytes: 2048, readTimeoutMs: 5000 }); const { scope } = make("orchestrator");
  try {
    store.transact("read_notes_fixture", {}, tx => { for (let i = 0; i < 3; i++) tx.put("note", `note-${i}`, { runId: problem.runId, problemId: problem.id, branchId: "b", summary: "只读公开笔记", sourceRefs: [], validityGeneration: 0 }, 0); });
    const first = await executeResearchRead(store, { problemId: problem.id, branchId: "b", query: { kind: "note", limit: 1 } }, scope); assert.equal(first.entries.length, 1); assert.ok(first.nextCursor);
    const second = await executeResearchRead(store, { problemId: problem.id, branchId: "b", query: { kind: "note", limit: 1, cursor: first.nextCursor! } }, scope); assert.notEqual(first.entries[0]!.reference.id, second.entries[0]!.reference.id); assert.equal(first.stateVersion, second.stateVersion);
    store.transact("large_read_note_fixture", {}, tx => tx.put("note", "huge", { runId: problem.runId, problemId: problem.id, branchId: "b", summary: "大公开记录".repeat(2000), sourceRefs: [] }));
    await assert.rejects(executeResearchRead(store, { problemId: problem.id, branchId: "b", query: { references: [ref("note", "huge")] } }, scope), /returned bytes/);
    let time = 0; await assert.rejects(executeResearchRead(store, { problemId: problem.id, branchId: "b", query: { references: [ref("problem", problem.id)] } }, scope, () => (time += 10000)), /timeout/);
    await assert.rejects(executeResearchRead(store, { problemId: problem.id, branchId: "b", query: { kind: "claim", limit: 1 } }, { ...scope, signal: AbortSignal.abort(new Error("reader cancelled")) }), /cancelled/);
    assert.equal(store.usage("global", problem.runId).toolExecutions, 4); store.audit();
  } finally { store.close(); }
  const denied = fixture({}, true);
  try { const { scope } = denied.make("solver"); await assert.rejects(executeResearchRead(denied.store, { problemId: denied.problem.id, branchId: "b", query: { references: [denied.ref("problem", denied.problem.id)] } }, scope), /role permission/); assert.equal(denied.store.usage("global", denied.problem.runId).toolExecutions, 0); } finally { denied.store.close(); }
});
