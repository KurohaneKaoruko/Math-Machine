import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createProblem } from "../../src/domain/problems.js";
import { parseConfig } from "../../src/runtime/config.js";
import { ResearchStore } from "../../src/storage/research-store.js";
import { initializeResearchAuthorization } from "../../src/research/authorization.js";
import { resolveExecutionPolicy } from "../../src/research/policy.js";
import { proposeResearchRoute, transitionResearchRoute, type RouteProposal } from "../../src/research/agenda.js";
import { selectResearchRoute } from "../../src/research/scheduler.js";
import { recordResearchProgress } from "../../src/research/progress.js";
import { coolResearchRoute, coolStagnantResearchRoute, reopenResearchRoute, refreshResearchAgenda } from "../../src/research/route-cooling.js";
import { equation } from "../fixtures/problems.js";
import { researchHead } from "../fixtures/research.js";

function fixture() {
  const problem = createProblem(equation, "run-agenda"), branch = { id: "b", runId: problem.runId, problemId: problem.id, assumptions: [], validityStatus: "current", coverage: "pending" };
  const store = new ResearchStore(mkdtempSync(join(tmpdir(), "mm-agenda-"))), head = researchHead(problem.runId); head.rootProblemId = problem.id;
  store.initialize(head, [{ kind: "problem", id: problem.id, data: problem }, { kind: "branch", id: branch.id, data: branch }]);
  initializeResearchAuthorization(store, resolveExecutionPolicy(parseConfig({ schemaVersion: 1, runRoot: "runs", provider: { mode: "mock" }, execution: { maxActiveRoutes: 2 } }), "research"));
  const proposal = (step: number): RouteProposal => ({ problemId: problem.id, branchId: branch.id, goal: "精确核验全部解", method: "experiment", parameters: { step }, assumptions: [], dependsOn: [], reason: "尝试不同的有界实验", obligation: problem.goal.obligations[0]!, sourceRefs: [] });
  return { store, problem, branch, proposal };
}
test("method routes exceed active capacity over time without creating new semantic branches or deleting history", () => {
  const { store, proposal } = fixture();
  try {
    for (let i = 0; i < 12; i++) {
      const route = proposeResearchRoute(store, proposal(i)).result.route;
      assert.equal(route.status, "ready");
      transitionResearchRoute(store, route.id, 1, "active", "选定有界实验");
      transitionResearchRoute(store, route.id, 2, "cooling", "本路线尚未减少缺口", { reopenCondition: "获得不同输入或新有效引理", nextWakeAt: new Date(Date.now() + 60000).toISOString() });
    }
    assert.equal(store.head().counts.routes, 12); assert.equal(store.list({ kind: "branch" }).length, 1);
    assert.equal(store.list({ kind: "route" }).filter(row => row.data.status === "cooling").length, 12);
    assert.equal(store.list({ kind: "agenda" }).length, 12); assert.equal(store.get("scope_status", "agenda-counters")!.data.activeRoutes, 0); store.audit();
  } finally { store.close(); }
});
test("gap-first selection ages waiting work and guarantees the oldest ready route every fifth selection beyond the candidate window", () => {
  const { store, proposal } = fixture();
  try {
    const low = Array.from({ length: 20 }, (_, i) => proposeResearchRoute(store, { ...proposal(i), obligation: "辅助探索" }).result.route.id);
    const high = proposeResearchRoute(store, proposal(100)).result.route.id;
    const seen = new Set<string>(), selections = [];
    for (let i = 1; i <= 105; i++) {
      const reads = store.metrics.rowsRead, result = selectResearchRoute(store, `selection-${i}`).result, selection = result.selection!;
      assert.ok(selection); assert.ok(store.metrics.rowsRead - reads < 1100);
      assert.equal(selection.ordinal, i); assert.equal(selection.fairness, i % 5 === 0);
      if (i === 1) assert.equal(selection.routeId, high);
      if (i % 5 === 0 && i <= 100) assert.equal(selection.routeId, low[i / 5 - 1]);
      seen.add(selection.routeId); selections.push(selection);
      const current = store.get("route", selection.routeId)!;
      assert.equal(current.data.lastSelectedOrdinal, i); assert.ok(current.data.attempts > 0);
      transitionResearchRoute(store, selection.routeId, current.revision, "ready", "有界周期结束，仍需后续验证");
    }
    assert.equal(seen.size, 21); assert.equal(store.head().selectionOrdinal, 105);
    const saved = store.head().stateVersion;
    assert.equal(selectResearchRoute(store, "selection-105").duplicate, true); assert.equal(store.head().stateVersion, saved);
    const events = store.commits(0, 128).filter(event => event.type === "research_route_selection");
    assert.ok(events.length); assert.ok(events.every(event => event.action && (event.action.result as any).selection.reason));
    store.audit();
  } finally { store.close(); }
});
test("scheduler readiness and fairness ordinal survive reopening without dispatching stale dependencies", () => {
  const { store, proposal, problem } = fixture(); const directory = store.directory;
  const route = proposeResearchRoute(store, proposal(1)).result.route;
  try {
    const first = selectResearchRoute(store).result.selection!; assert.equal(first.ordinal, 1);
    transitionResearchRoute(store, route.id, store.get("route", route.id)!.revision, "ready", "继续同一路线");
    store.transact("dependency_fixture", {}, tx => tx.put("claim", "old-lemma", { runId: problem.runId, problemId: problem.id, branchId: "b", validityStatus: "current", kind: "established", coverage: { complete: true } }));
    const old = proposeResearchRoute(store, { ...proposal(2), dependsOn: ["old-lemma"] }).result.route;
    store.transact("stale_dependency_fixture", {}, tx => tx.put("claim", "old-lemma", { ...tx.get("claim", "old-lemma")!.data, validityStatus: "stale" }));
    const second = selectResearchRoute(store).result;
    assert.equal(second.selection!.ordinal, 2); assert.ok(second.rejected.some(item => item.routeId === old.id));
    assert.equal(store.get("route", old.id)!.data.status, "blocked");
    transitionResearchRoute(store, route.id, store.get("route", route.id)!.revision, "ready", "继续");
  } finally { store.close(); }
  const reopened = new ResearchStore(directory);
  try { assert.equal(selectResearchRoute(reopened).result.selection!.ordinal, 3); reopened.audit(); } finally { reopened.close(); }
});
test("active route capacity, optimistic versions and explicit transition reasons are enforced atomically", () => {
  const { store, proposal } = fixture();
  try {
    const routes = [0, 1, 2].map(i => proposeResearchRoute(store, proposal(i)).result.route);
    for (const route of routes.slice(0, 2)) transitionResearchRoute(store, route.id, 1, "active", "占用有限活跃名额");
    assert.throws(() => transitionResearchRoute(store, routes[2]!.id, 1, "active", "不能越过容量"), /capacity/);
    assert.throws(() => transitionResearchRoute(store, routes[0]!.id, 1, "cooling", "旧版本"), /version/);
    assert.throws(() => transitionResearchRoute(store, routes[0]!.id, 2, "cooling", ""), /reason/);
    transitionResearchRoute(store, routes[0]!.id, 2, "exhausted", "当前能力下该路线不可执行");
    transitionResearchRoute(store, routes[2]!.id, 1, "active", "复用已释放的活跃名额");
    assert.equal(store.get("scope_status", "agenda-counters")!.data.activeRoutes, 2); store.audit();
  } finally { store.close(); }
});
test("route dependencies and parent identities cannot merge incompatible assumptions", () => {
  const { store, problem, branch, proposal } = fixture();
  try {
    store.transact("foreign_scope_fixture", {}, tx => { tx.put("branch", "foreign", { ...branch, id: "foreign", assumptions: ["x>0"] }); tx.put("claim", "foreign-lemma", { id: "foreign-lemma", runId: problem.runId, problemId: problem.id, branchId: "foreign", kind: "established", validityStatus: "current", coverage: { complete: true } }); });
    assert.throws(() => proposeResearchRoute(store, { ...proposal(0), dependsOn: ["foreign-lemma"] }), /Cross-assumption/);
    assert.throws(() => proposeResearchRoute(store, { ...proposal(0), assumptions: ["x>0"] }), /assumptions/);
    assert.throws(() => proposeResearchRoute(store, { ...proposal(0), parentRouteId: "missing" }), /parent/);
    const parent = proposeResearchRoute(store, proposal(0)).result.route;
    assert.throws(() => proposeResearchRoute(store, { ...proposal(1), branchId: "foreign", assumptions: ["x>0"], parentRouteId: parent.id }), /parent/);
    assert.throws(() => proposeResearchRoute(store, { ...proposal(2), permissions: { shell: true } }), /Invalid route proposal/);
    assert.equal(store.head().counts.routes, 1); store.audit();
  } finally { store.close(); }
});
test("blocked dependencies, failure reasons and idempotent proposals persist across reopen", () => {
  const { store, proposal, problem } = fixture(); let routeId: string; const directory = store.directory;
  try {
    store.transact("unverified_lemma_fixture", {}, tx => tx.put("claim", "pending-lemma", { id: "pending-lemma", runId: problem.runId, problemId: problem.id, branchId: "b", kind: "candidate", validityStatus: "current", coverage: { complete: false } }));
    const input = { ...proposal(0), dependsOn: ["pending-lemma"], reopenCondition: "所需引理通过当前验证" };
    const result = proposeResearchRoute(store, input, "proposal-once"); routeId = result.result.route.id;
    const before = store.head().stateVersion; assert.equal(proposeResearchRoute(store, input, "proposal-once").duplicate, true); assert.equal(store.head().stateVersion, before);
    assert.equal(result.result.route.status, "blocked");
    assert.throws(() => proposeResearchRoute(store, input), /Known research route/); store.audit();
  } finally { store.close(); }
  const reopened = new ResearchStore(directory);
  try { const route = reopened.get("route", routeId!)!.data; assert.equal(route.status, "blocked"); assert.deepEqual(route.dependsOn, ["pending-lemma"]); assert.equal(route.reopenCondition, "所需引理通过当前验证"); reopened.audit(); }
  finally { reopened.close(); }
});
test("stagnation cools only the current route and bounds unchanged re-exploration rather than restarting every epoch", () => {
  const { store, proposal, problem } = fixture();
  try {
    store.transact("configuration_fixture", {}, tx => tx.put("configuration", "configuration", { config: { stagnationLimit: 3 } }));
    const route = proposeResearchRoute(store, proposal(0)).result.route;
    for (let i = 1; i <= 3; i++) {
      store.transact("epoch_fixture", {}, tx => { tx.head.currentEpochId = `e${i}`; tx.put("epoch", `e${i}`, { runId: problem.runId, branchId: "b", routeId: route.id, phase: "completed" }, 0); });
      recordResearchProgress(store, { epochId: `e${i}`, routeId: route.id, evidenceIds: [], claimIds: [], refutationIds: [] }, i * 1000);
      assert.equal(coolStagnantResearchRoute(store, route.id, [], i * 1000).cooled, i === 3);
    }
    assert.equal(store.get("route", route.id)!.data.status, "cooling"); assert.equal(store.head().lifecycle, "created");
    assert.equal(selectResearchRoute(store).result.selection, null);
    assert.throws(() => proposeResearchRoute(store, { ...proposal(0), goal: "新周期里重写名称" }), /Known research route/);
    const basis = { kind: "bounded_reexploration" as const, reason: "一次有界重新诊断，不重置累计账本", sourceRefs: [] };
    assert.throws(() => reopenResearchRoute(store, route.id, store.get("route", route.id)!.revision, basis, 4000), /not expired/);
    const wake = Date.parse(store.get("route", route.id)!.data.nextWakeAt);
    reopenResearchRoute(store, route.id, store.get("route", route.id)!.revision, basis, wake);
    coolResearchRoute(store, route.id, store.get("route", route.id)!.revision, "stagnation", "一次探索后仍无新输入", [], wake + 1);
    assert.throws(() => reopenResearchRoute(store, route.id, store.get("route", route.id)!.revision, basis, wake + 1000000), /already used/);
    const other = proposeResearchRoute(store, proposal(1)).result.route;
    assert.equal(selectResearchRoute(store).result.selection!.routeId, other.id); store.audit();
  } finally { store.close(); }
});
test("permanent failures are never reopened by elapsed time or a new automatic epoch", () => {
  const { store, proposal } = fixture();
  try {
    const route = proposeResearchRoute(store, proposal(0)).result.route;
    coolResearchRoute(store, route.id, 1, "permanent", "工具权限被拒绝，须明确修复", [], 0);
    for (const kind of ["bounded_reexploration", "new_evidence", "dependency"] as const) assert.throws(() => reopenResearchRoute(store, route.id, 2, { kind, reason: "时间已经过去", sourceRefs: [] }, 100000000), /Permanent/);
    assert.equal(store.get("route", route.id)!.data.status, "blocked"); assert.equal(selectResearchRoute(store).result.selection, null); store.audit();
  } finally { store.close(); }
});
test("three rejected duplicate refreshes persist at least one minute of exponential exploration cooldown capped at fifteen minutes", () => {
  const { store } = fixture(); const directory = store.directory;
  let next = 0;
  try {
    for (let i = 1; i <= 8; i++) {
      const now = next, state = refreshResearchAgenda(store, true, now); assert.equal(state.allowed, true); next = state.nextRefreshAt;
      const wait = next - now; assert.equal(wait, i < 3 ? 1000 : Math.min(900000, 60000 * 2 ** (i - 3)));
      const version = store.head().stateVersion;
      for (let j = 0; j < 20; j++) assert.equal(refreshResearchAgenda(store, true, now + 1).allowed, false);
      assert.equal(store.head().stateVersion, version);
    }
    store.audit();
  } finally { store.close(); }
  const reopened = new ResearchStore(directory);
  try {
    assert.equal(refreshResearchAgenda(reopened, true, next - 1).allowed, false);
    const changed = refreshResearchAgenda(reopened, false, next); assert.equal(changed.duplicateRefreshes, 0); assert.equal(changed.nextRefreshAt, next + 1000); reopened.audit();
  } finally { reopened.close(); }
});
