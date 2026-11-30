import assert from "node:assert/strict";
import test from "node:test";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { runResearchEngine } from "../../src/research/epoch.js";
import { classifyResearchIdle } from "../../src/research/idle.js";
import { researchEngineDriver, researchEngineFixture } from "../fixtures/research-engine.js";
import { scriptedResearchDriver } from "../fixtures/research.js";
import { equation } from "../fixtures/problems.js";
import type { DriverFactory } from "../../src/workflow/solve.js";

function noIdeaDriver(): DriverFactory {
  return (task, context) => {
    assert.equal(task.role, "orchestrator", "an unchanged cooled Solver must never be replayed by agenda refresh");
    const route = context.research!.route!, feedback = context.feedback as any;
    return scriptedResearchDriver([fauxAssistantMessage([fauxToolCall("submit_plan", { diagnosis: { routeId: route.id, expectedRouteRevision: feedback.expectedRouteRevision, validityGeneration: feedback.validityGeneration,
      summary: "模型说不会做；这只是待诊断意见，不是能力证据", gaps: [context.problem.goal.obligations[0]!], sourceRefs: [context.research!.references.find(ref => ref.kind === "route" && ref.id === route.id)!], action: "cool" } })], { stopReason: "toolUse" }), fauxAssistantMessage([fauxText('{"submitted":true}')])], `no-idea-${task.id}`);
  };
}
test("a model saying it cannot solve only causes bounded Planner-only refreshes and durable cancellable backoff, never false capability waiting", async () => {
  const { store, problem } = researchEngineFixture(); let now = Date.now(); const waits: number[] = []; const driver = noIdeaDriver();
  try {
    await runResearchEngine(store, { driverFactory: driver, now: () => now, sleep: async milliseconds => { assert.equal(store.head().lifecycle, "waiting_retry"); waits.push(milliseconds); now += milliseconds; }, afterEpoch: epoch => { if (epoch.number === 5) store.transact("pause_exploration_fixture", {}, tx => { tx.head.lifecycle = "paused"; }); } });
    assert.deepEqual(waits, [1000, 1000, 60000]); assert.equal(store.head().epochNumber, 5); assert.equal(store.head().lifecycle, "paused"); assert.equal(store.head().mathematicalOutcome, "unresolved"); assert.equal(store.head().terminationReason, null);
    assert.equal(store.usage("global", problem.runId).modelRequests, 10); assert.equal(store.list({ kind: "claim" }).length, 0); assert.equal(store.list({ kind: "blocker" }).length, 0); assert.equal(store.list({ kind: "route" }).length, 1);
    assert.equal(store.get("scope_status", "agenda-refresh")!.data.duplicateRefreshes, 4); store.audit();
  } finally { store.close(); }
});
test("unsupported universal proof still performs executable finite experiments and keeps the uncovered infinite-domain obligation", async () => {
  const { expression: _expression, ...base } = equation;
  const n = { kind: "symbol" as const, name: "n" };
  const { store } = researchEngineFixture({}, { ...base, operation: "predicate", variables: { n: { kind: "integer" } }, quantifiers: [], searchRange: { start: 0, end: 10 }, predicate: { kind: "less_equal", right: { kind: "operation", op: "power", args: [n, { kind: "integer", value: "2" }] }, left: { kind: "integer", value: "0" } }, goal: { kind: "prove", statement: "所有整数的平方非负", obligations: [] } });
  try {
    await runResearchEngine(store, { driverFactory: researchEngineDriver(store, 1), afterEpoch: epoch => { assert.equal(classifyResearchIdle(store), null); if (epoch.number === 3) store.transact("pause_experiment_fixture", {}, tx => { tx.head.lifecycle = "paused"; }); } });
    assert.equal(store.head().lifecycle, "paused"); assert.equal(store.head().mathematicalOutcome, "unresolved"); assert.equal(store.list({ kind: "blocker" }).length, 0);
    assert.ok(store.list({ kind: "evidence" }).length > 0); assert.ok(store.list({ kind: "claim" }).every(record => record.data.coverage.missingObligations.includes("finite_samples_do_not_cover_infinite_domain"))); store.audit();
  } finally { store.close(); }
});
test("only a source-linked actual certificate gap with no executable structured experiment and no ready subgoal permits capability waiting", async () => {
  const { expression: _expression, ...base } = equation;
  const { store } = researchEngineFixture({}, { ...base, operation: "prose", variables: {}, quantifiers: [], goal: { kind: "prove", statement: "一个尚未形式化的文字命题", obligations: [] } });
  const regular = researchEngineDriver(store, 1, false), noIdea = noIdeaDriver();
  try {
    await runResearchEngine(store, { driverFactory: (task, context) => task.role === "orchestrator" && context.research!.route!.stagnantRounds > 0 ? noIdea(task, context) : regular(task, context) });
    assert.equal(store.head().lifecycle, "awaiting_capability"); assert.equal(store.head().epochNumber, 2); assert.equal(store.head().terminationReason, null); assert.equal(store.head().mathematicalOutcome, "unresolved");
    const blocker = store.list({ kind: "blocker" })[0]!.data; assert.equal(blocker.reason, "missing_executable_proof_certificate"); assert.ok(blocker.sourceRefs.length); assert.match(blocker.requiredAction, /没有结构化谓词或表达式/);
    const source = store.get("claim", blocker.sourceRefs[0].id)!.data; assert.ok(source.coverage.missingObligations.includes("unsupported_original_goal_certificate")); assert.equal(source.reviewIds.length, 2); store.audit();
  } finally { store.close(); }
});
test("an open exploration goal never completes from finite observations, and a missing original interpretation blocks before model dispatch", async () => {
  const { store } = researchEngineFixture({}, { ...equation, goal: { kind: "explore", statement: "探索而非求出完整解集", obligations: [] } });
  try {
    await runResearchEngine(store, { driverFactory: researchEngineDriver(store, 1), afterEpoch: epoch => { if (epoch.number === 3) store.transact("pause_open_fixture", {}, tx => { tx.head.lifecycle = "paused"; }); } });
    assert.equal(store.head().lifecycle, "paused"); assert.equal(store.head().mathematicalOutcome, "unresolved"); assert.equal(store.head().terminationReason, null); store.audit();
  } finally { store.close(); }
  const missing = researchEngineFixture({}, { ...equation, ambiguities: ["需用户澄清目标含义"] });
  try {
    await runResearchEngine(missing.store, { driverFactory: () => { throw new Error("ambiguous original input must not dispatch"); } });
    assert.equal(missing.store.head().lifecycle, "awaiting_input"); assert.equal(missing.store.head().epochNumber, 0); assert.equal(missing.store.list({ kind: "attempt" }).length, 0); missing.store.audit();
  } finally { missing.store.close(); }
});
test("an idle Planner may propose a structurally new experiment route but cannot rerun the old cooled DAG", async () => {
  const { store } = researchEngineFixture(), noIdea = noIdeaDriver(), regular = researchEngineDriver(store); const solverEpochs: number[] = [];
  try {
    await runResearchEngine(store, { driverFactory: (task, context) => {
      if (store.head().epochNumber === 1) return noIdea(task, context);
      if (task.role === "solver") solverEpochs.push(store.head().epochNumber);
      if (!(context.feedback as any)?.agendaRefreshOnly) return regular(task, context);
      const route = context.research!.route!, feedback = context.feedback as any, sources = [context.research!.references.find(ref => ref.kind === "route" && ref.id === route.id)!];
      return scriptedResearchDriver([fauxAssistantMessage([fauxToolCall("submit_plan", { diagnosis: { routeId: route.id, expectedRouteRevision: feedback.expectedRouteRevision, validityGeneration: feedback.validityGeneration, summary: "由旧路线的公开失败提出新的有界实验", gaps: [context.problem.goal.obligations[0]!], sourceRefs: sources, action: "experiment",
        nextRoute: { problemId: task.problemId, branchId: task.branchId, parentRouteId: route.id, goal: "新的有界实验", method: "experiment", parameters: { range: { start: 0, end: 10 } }, assumptions: context.branch.assumptions, dependsOn: [], reason: "以具体范围替代旧直接请求", obligation: context.problem.goal.obligations[0]!, sourceRefs: sources } } })], { stopReason: "toolUse" }), fauxAssistantMessage([fauxText('{"submitted":true}')])], `refresh-route-${task.id}`);
    }, afterEpoch: epoch => { if (epoch.number === 3) store.transact("pause_new_experiment_fixture", {}, tx => { tx.head.lifecycle = "paused"; }); } });
    assert.deepEqual(solverEpochs, [3]); assert.ok(store.list({ kind: "route" }).some(record => record.data.method === "experiment")); assert.equal(store.list({ kind: "blocker" }).length, 0); store.audit();
  } finally { store.close(); }
});
