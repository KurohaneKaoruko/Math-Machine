import assert from "node:assert/strict";
import test from "node:test";
import { readAuthorization } from "../../src/research/authorization.js";
import { advanceResearchController, beginResearchEpoch, openResearchEpoch } from "../../src/research/controller.js";
import { executeResearchEpoch, runResearchEngine } from "../../src/research/epoch.js";
import { proposeResearchRoute } from "../../src/research/agenda.js";
import { researchEngineDriver, researchEngineFixture } from "../fixtures/research-engine.js";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { scriptedResearchDriver } from "../fixtures/research.js";

test("connected four-role research crosses old planning/default-time limits, retains public memory and cumulative consumption without declaring a solution", async () => {
  const { store, problem } = researchEngineFixture({ epoch: { activeTimeLimitMs: 240000 } }); let now = Date.now(); const regular = researchEngineDriver(store);
  try {
    const result = await runResearchEngine(store, { driverFactory: (task, context) => { if (task.role === "orchestrator") now += 180000; return regular(task, context); }, now: () => now, afterEpoch: epoch => { if (epoch.number === 4) store.transact("pause_engine_fixture", {}, tx => { tx.head.lifecycle = "paused"; }); } });
    assert.equal(result.reason, "inactive"); const head = store.head(); assert.equal(head.epochNumber, 4); assert.equal(head.lifecycle, "paused"); assert.equal(head.mathematicalOutcome, "unresolved"); assert.equal(head.terminationReason, null);
    assert.equal(head.rootProblemId, problem.id); assert.equal(store.list({ kind: "problem" }).length, 1); assert.equal(store.usage("global", problem.runId).planningRounds, 4); assert.equal(store.usage("global", problem.runId).modelRequests, 32);
    assert.equal(head.clock.activeMs, 720000); // 虚拟控制器时钟，绝非十二分钟真实墙钟验收。
    const epochs = store.list({ kind: "epoch" }); assert.ok(epochs.every(record => record.data.phase === "completed" && record.data.modelRequests === 8 && record.data.planningRounds === 1));
    assert.equal(store.list({ kind: "note" }).length, 4); assert.equal(store.list({ kind: "claim" }).length, 4); assert.ok(store.list({ kind: "claim" }).every(record => record.data.kind !== "established"));
    const sessionRows = store.db.prepare("SELECT id FROM records WHERE kind='scope_status' AND json_type(data,'$.sessionId')='text' LIMIT 32").all() as unknown as { id: string }[];
    const sessions = sessionRows.map(row => store.get("scope_status", row.id)!); assert.equal(sessions.length, 16); assert.equal(new Set(sessions.map(record => record.data.instanceId)).size, 16);
    const policy = store.readView(view => readAuthorization({ head: view.head(), get: view.get }).policy); assert.equal(policy.activeTimeLimitMs, null); assert.equal(policy.budget.global.timeMs, null); store.audit();
  } finally { store.close(); }
});
test("a local model-request ceiling closes the epoch and opens the next without replenishing cumulative usage or dispatching over the ceiling", async () => {
  const { store, problem, proposal } = researchEngineFixture({ epoch: { modelRequests: 1 } });
  try {
    for (let i = 0; i < 3; i++) proposeResearchRoute(store, { ...proposal, parameters: { independentRoute: i } });
    await runResearchEngine(store, { driverFactory: researchEngineDriver(store), afterEpoch: epoch => { if (epoch.number === 3) store.transact("pause_local_fixture", {}, tx => { tx.head.lifecycle = "paused"; }); } });
    assert.equal(store.head().epochNumber, 3); assert.equal(store.head().lifecycle, "paused"); assert.equal(store.usage("global", problem.runId).modelRequests, 3);
    for (const epoch of store.list({ kind: "epoch" })) assert.equal(store.usage("epoch", epoch.id).modelRequests, 1);
    assert.equal(store.list({ kind: "claim" }).length, 0); assert.equal(store.list({ kind: "evidence" }).length, 0); assert.ok(store.list({ kind: "task", limit: 128 }).every(record => !["pending", "running"].includes(record.data.executionStatus))); store.audit();
  } finally { store.close(); }
});
test("an already committed epoch execution checkpoint is reused without re-running Pi roles or actual workers", async () => {
  const { store, problem } = researchEngineFixture();
  try {
    const epoch = openResearchEpoch(store)!; beginResearchEpoch(store, epoch.id); const options = { driverFactory: researchEngineDriver(store) };
    await executeResearchEpoch(store, epoch, options); const version = store.head().stateVersion, usage = store.usage("global", problem.runId);
    await executeResearchEpoch(store, epoch, { driverFactory: () => { throw new Error("committed roles must not restart"); } }); assert.equal(store.head().stateVersion, version); assert.deepEqual(store.usage("global", problem.runId), usage);
    await advanceResearchController(store, { executeEpoch: current => executeResearchEpoch(store, current, options) }); assert.equal(store.head().counts.epochs, 1); assert.equal(store.usage("global", problem.runId).modelRequests, 8); store.audit();
  } finally { store.close(); }
});
test("a truncated Solver becomes source-linked failure feedback, not the end of the research", async () => {
  const { store } = researchEngineFixture(); const regular = researchEngineDriver(store); let failureSeen = false;
  try {
    await runResearchEngine(store, { driverFactory: (task, context) => {
      if (store.head().epochNumber === 1 && task.role === "solver") return scriptedResearchDriver([fauxAssistantMessage([fauxText("未完成的草稿")], { stopReason: "length" })], "engine-truncation");
      if (store.head().epochNumber === 2 && task.role === "orchestrator") failureSeen = (context.feedback as any).failureSources.length > 0;
      return regular(task, context);
    }, afterEpoch: epoch => { if (epoch.number === 3) store.transact("pause_truncation_fixture", {}, tx => { tx.head.lifecycle = "paused"; }); } });
    assert.equal(store.head().epochNumber, 3); assert.equal(failureSeen, true); assert.equal(store.list({ kind: "claim" }).length, 2);
    assert.ok(store.list({ kind: "task", limit: 128 }).some(record => record.data.role === "solver" && record.data.executionStatus === "failed")); assert.equal(store.head().terminationReason, null); store.audit();
  } finally { store.close(); }
});
test("a Planner DAG establishes and independently reviews its lemma before the dependent Solver consumes it", async () => {
  const { store } = researchEngineFixture(); let certifiedDependencySeen = false;
  const regular = researchEngineDriver(store, 1, false);
  try {
    await runResearchEngine(store, { driverFactory: (task, context) => {
      let payload: any, name: string;
      if (task.role === "orchestrator") {
        name = "submit_plan"; const feedback = context.feedback as any;
        const node = { role: "solver", inputEvidenceIds: [], allowedTools: ["math_calculate", "research_read"], expectedOutput: "作用域明确的公开候选" };
        payload = { plan: { reason: "先核验引理再使用", nodes: [{ ...node, key: "lemma", goal: "先建立一个根的引理", dependsOn: [] }, { ...node, key: "original", goal: "使用独立引理核验全部根", dependsOn: ["lemma"] }] }, diagnosis: { routeId: context.research!.route!.id, expectedRouteRevision: feedback.expectedRouteRevision, validityGeneration: feedback.validityGeneration, summary: "依赖有向无环", sourceRefs: [], gaps: [], action: "continue" } };
      } else if (task.role === "solver") {
        name = "submit_candidate"; const lemma = context.claims.find(claim => claim.scope === "lemma");
        const first = task.goal.includes("先建立"); if (!first) { assert.ok(lemma); assert.equal(lemma!.kind, "established"); certifiedDependencySeen = true; }
        payload = { statement: first ? "引理：1 是一个根" : "全部根为 ±1", derivation: ["精确代入与因式分解"], conditions: [], scope: first ? "lemma" : "original_goal", kind: "candidate", evidenceIds: [], dependsOn: first ? [] : [lemma!.id], values: first ? [{ kind: "integer", value: "1" }] : [{ kind: "integer", value: "-1" }, { kind: "integer", value: "1" }], ...(first ? { lemmaGoal: { operation: "equation", expression: context.problem.expression, goal: { kind: "one", statement: "存在一个根" } } } : {}) };
      } else return regular(task, context);
      return scriptedResearchDriver([fauxAssistantMessage([fauxToolCall(name, payload)], { stopReason: "toolUse" }), fauxAssistantMessage([fauxText('{"submitted":true}')])], `engine-dag-${task.id}`);
    }, afterEpoch: () => { if (store.head().lifecycle !== "completed") store.transact("pause_dag_fixture", {}, tx => { tx.head.lifecycle = "paused"; }); } });
    assert.equal(certifiedDependencySeen, true); assert.equal(store.list({ kind: "claim" }).length, 2); assert.ok(store.list({ kind: "claim" }).every(record => record.data.kind === "established")); assert.equal(store.list({ kind: "review" }).length, 4); store.audit();
  } finally { store.close(); }
});
test("only independently certified original coverage stops connected research, without another Planner or new dispatch on reentry", async () => {
  const { store, problem } = researchEngineFixture();
  try {
    await runResearchEngine(store, { driverFactory: researchEngineDriver(store, 2) });
    assert.equal(store.head().lifecycle, "completed"); assert.equal(store.head().mathematicalOutcome, "established"); assert.equal(store.head().epochNumber, 2);
    assert.equal(store.head().terminationReason, "original_goal_established"); assert.ok(store.get("scope_status", "global-completion"));
    const usage = store.usage("global", problem.runId), version = store.head().stateVersion;
    await runResearchEngine(store, { driverFactory: () => { throw new Error("completed research must never dispatch"); } });
    assert.deepEqual(store.usage("global", problem.runId), usage); assert.equal(store.head().stateVersion, version); store.audit();
  } finally { store.close(); }
});
