import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createProblem } from "../../src/domain/problems.js";
import { parseRecord } from "../../src/domain/schemas.js";
import { makeTask } from "../../src/workflow/tasks.js";
import { parseConfig } from "../../src/runtime/config.js";
import { initializeResearchAuthorization } from "../../src/research/authorization.js";
import { proposeResearchRoute } from "../../src/research/agenda.js";
import { recordResearchProgress } from "../../src/research/progress.js";
import { resolveExecutionPolicy } from "../../src/research/policy.js";
import { processResearchInvalidation, researchValidity } from "../../src/research/validity.js";
import { coolResearchRoute, reopenResearchRoute } from "../../src/research/route-cooling.js";
import { ResearchStore } from "../../src/storage/research-store.js";
import { domainMetadataId } from "../../src/storage/domain-keys.js";
import { submitCandidate, submitReview } from "../../src/verification/claims.js";
import { checkClaim } from "../../src/verification/gate.js";
import { mathRegistry } from "../../src/tools/registry.js";
import { equation } from "../fixtures/problems.js";
import { researchHead } from "../fixtures/research.js";

const integer = (value: string) => ({ kind: "integer" as const, value });
function fixture() {
  const problem = createProblem(equation, "run-progress"), branch = parseRecord("Branch", { schemaVersion: 1, id: "b", runId: problem.runId, problemId: problem.id, version: 1, assumptions: [], coverage: "pending", validityStatus: "current" });
  const tasks = ["solver", "skeptic", "verifier"].map(role => makeTask({ runId: problem.runId, problems: [problem] }, role as "solver", branch, role, "plan"));
  const store = new ResearchStore(mkdtempSync(join(tmpdir(), "mm-research-progress-"))), head = researchHead(problem.runId); head.rootProblemId = problem.id; head.lifecycle = "running";
  store.initialize(head, [{ kind: "problem", id: problem.id, data: problem }, { kind: "branch", id: branch.id, data: branch }, ...tasks.map(task => ({ kind: "task" as const, id: task.id, data: task }))]);
  initializeResearchAuthorization(store, resolveExecutionPolicy(parseConfig({ schemaVersion: 1, runRoot: "runs", provider: { mode: "mock" } }), "research"));
  const proposal = { problemId: problem.id, branchId: branch.id, goal: "展示标题", method: "direct" as const, parameters: { operation: "solve" }, assumptions: [], dependsOn: [], reason: "核验原目标", obligation: problem.goal.obligations[0]!, sourceRefs: [] };
  const route = proposeResearchRoute(store, proposal).result.route;
  const epoch = (id: string) => store.transact("epoch_fixture", {}, tx => { tx.head.currentEpochId = id; tx.put("epoch", id, { runId: problem.runId, branchId: branch.id, routeId: route.id, phase: "created" }, 0); });
  const scope = { runId: problem.runId, problemId: problem.id, branchId: branch.id, taskId: tasks[2]!.id, assumptions: [], allowedTools: ["math_calculate"], seed: 1 };
  const payload = { statement: "全部根的候选", derivation: ["公开草稿"], conditions: [], scope: "original_goal" as const, kind: "candidate" as const, evidenceIds: [], dependsOn: [], values: [integer("-1"), integer("1")] };
  const approve = (claimId: string) => { for (const task of tasks.slice(1)) submitReview(store, task, { claimId, verdict: "accepted", checkedObligations: [], gaps: [], suggestions: [], counterexampleEvidenceIds: [] }); };
  return { store, problem, tasks, route, proposal, epoch, scope, payload, approve };
}
test("route/candidate fingerprints ignore display prose and random claim identities while retaining structured changes", () => {
  const { store, tasks, proposal, payload } = fixture();
  try {
    assert.throws(() => proposeResearchRoute(store, { ...proposal, goal: "只是换一个任务名称", reason: "重写解释措辞" }), /Known research route/);
    assert.ok(proposeResearchRoute(store, { ...proposal, parameters: { operation: "factor" } }).result.route);
    const first = submitCandidate(store, tasks[0]!, payload), second = submitCandidate(store, tasks[0]!, { ...payload, statement: "完全不同的表述", derivation: ["另一种措辞"], values: [...payload.values].reverse() });
    const key = (id: string) => store.get("scope_status", domainMetadataId("candidateKeys", id))!.data.value.fingerprint;
    assert.notEqual(first.id, second.id); assert.equal(key(first.id), key(second.id)); assert.equal(store.get("fingerprint", key(first.id))!.data.count, 2);
    const changed = submitCandidate(store, tasks[0]!, { ...payload, values: [integer("1")] }); assert.notEqual(key(first.id), key(changed.id)); store.audit();
  } finally { store.close(); }
});
test("actual cached evidence is progress only once; old evidence completing independently reviewed obligations is still substantive", async () => {
  const { store, tasks, route, epoch, scope, payload, approve, problem } = fixture();
  try {
    epoch("e1"); const claim = submitCandidate(store, tasks[0]!, payload);
    assert.equal((await checkClaim(store, claim.id, { ...scope, epochId: "e1" })).accepted, false);
    const evidenceIds = store.list({ kind: "evidence" }).map(row => row.id), calls = store.usage("global", problem.runId).toolExecutions;
    const first = recordResearchProgress(store, { epochId: "e1", routeId: route.id, evidenceIds, claimIds: [claim.id], refutationIds: [] }, 1000).result;
    assert.ok(first.newEvidenceIds.length); assert.equal(first.resolvedObligations.length, 0); assert.equal(first.substantive, true);
    epoch("e2"); const repeated = recordResearchProgress(store, { epochId: "e2", routeId: route.id, evidenceIds, claimIds: [claim.id], refutationIds: [] }, 2000).result;
    assert.equal(repeated.substantive, false); assert.equal(store.get("route", route.id)!.data.stagnantRounds, 1); assert.equal(store.head().lastProgressAt, new Date(1000).toISOString());
    epoch("e3"); approve(claim.id); assert.equal((await checkClaim(store, claim.id, { ...scope, epochId: "e3" })).accepted, true);
    assert.equal(store.usage("global", problem.runId).toolExecutions, calls);
    const completed = recordResearchProgress(store, { epochId: "e3", routeId: route.id, evidenceIds, claimIds: [claim.id], refutationIds: [] }, 3000).result;
    assert.equal(completed.newEvidenceIds.length, 0); assert.deepEqual(completed.resolvedObligations.slice().sort(), problem.goal.obligations.slice().sort()); assert.equal(completed.substantive, true);
    assert.equal(store.get("route", route.id)!.data.stagnantRounds, 0); assert.equal(store.head().lastProgressAt, new Date(3000).toISOString());
    const version = store.head().stateVersion; assert.equal(recordResearchProgress(store, { epochId: "e3", routeId: route.id, evidenceIds, claimIds: [claim.id], refutationIds: [] }, 4000).duplicate, true); assert.equal(store.head().stateVersion, version);
    epoch("e4"); const activity = recordResearchProgress(store, { epochId: "e4", routeId: route.id, evidenceIds: [], claimIds: [], refutationIds: [] }, 4000).result; assert.equal(activity.substantive, false); store.audit();
  } finally { store.close(); }
});
test("new independently checked lemmas count separately from evidence and candidate prose", async () => {
  const { store, tasks, route, epoch, scope, payload, approve } = fixture();
  try {
    epoch("e1");
    const lemma = submitCandidate(store, tasks[0]!, { ...payload, scope: "lemma", lemmaGoal: { operation: "equation", expression: equation.expression!, goal: { kind: "one", statement: "一个根" } } });
    approve(lemma.id); assert.equal((await checkClaim(store, lemma.id, { ...scope, epochId: "e1" })).accepted, true);
    const result = recordResearchProgress(store, { epochId: "e1", routeId: route.id, evidenceIds: [], claimIds: [lemma.id], refutationIds: [] }).result;
    assert.deepEqual(result.establishedClaimIds, [lemma.id]); assert.equal(result.resolvedObligations.length, 0);
    epoch("e2"); assert.equal(recordResearchProgress(store, { epochId: "e2", routeId: route.id, evidenceIds: [], claimIds: [lemma.id], refutationIds: [] }).result.substantive, false); store.audit();
  } finally { store.close(); }
});
test("progress rejects cross-scope sources and never manufactures evidence for tool activity", async () => {
  const { store, route, epoch, scope, problem } = fixture();
  try {
    epoch("e1"); const registry = mathRegistry(store), args = { problemId: problem.id, branchId: "b", request: { operation: "evaluate", expression: integer("42") } };
    await registry.execute("math_calculate", args, { ...scope, epochId: "e1" });
    const cache = await registry.execute("math_calculate", args, { ...scope, epochId: "e1" }) as { reused: boolean }; assert.equal(cache.reused, true);
    assert.equal(store.list({ kind: "evidence" }).length, 1);
    assert.throws(() => recordResearchProgress(store, { epochId: "e1", routeId: route.id, evidenceIds: ["missing"], claimIds: [], refutationIds: [] }), /scope/);
    const result = recordResearchProgress(store, { epochId: "e1", routeId: route.id, evidenceIds: [], claimIds: [], refutationIds: [] }).result;
    assert.equal(result.substantive, false); assert.equal(store.usage("global", problem.runId).toolExecutions, 1); store.audit();
  } finally { store.close(); }
});
test("an independently recomputed counterexample is progress but its repeated reference is only activity", async () => {
  const { store, tasks, route, epoch, scope, payload } = fixture();
  try {
    epoch("e1"); const claim = submitCandidate(store, tasks[0]!, { ...payload, values: [integer("1")] });
    for (const task of tasks.slice(1)) submitReview(store, task, { claimId: claim.id, verdict: "accepted", checkedObligations: [], gaps: [], suggestions: [], counterexampleEvidenceIds: [], ...(task.role === "skeptic" ? { counterexamples: [integer("-1")] } : {}) });
    const checked = await checkClaim(store, claim.id, { ...scope, epochId: "e1" }); assert.equal(checked.conflict, true); assert.equal(checked.originalRefuted, false);
    while (store.readView(view => researchValidity({ head: view.head(), get: view.get }).pendingJobs)) processResearchInvalidation(store);
    const refutationIds = store.list({ kind: "scope_status", limit: 128 }).filter(row => row.data.name === "refutations").map(row => row.id); assert.equal(refutationIds.length, 1);
    const first = recordResearchProgress(store, { epochId: "e1", routeId: route.id, evidenceIds: [], claimIds: [], refutationIds }).result;
    assert.deepEqual(first.refutationIds, refutationIds); assert.equal(first.substantive, true);
    epoch("e2"); assert.equal(recordResearchProgress(store, { epochId: "e2", routeId: route.id, evidenceIds: [], claimIds: [], refutationIds }).result.substantive, false); store.audit();
  } finally { store.close(); }
});
test("a newly certified actual lemma reopens the same cooled route with source versions and preserved failure history", async () => {
  const { store, tasks, proposal, epoch, payload, scope, approve } = fixture();
  try {
    epoch("e1"); const lemma = submitCandidate(store, tasks[0]!, { ...payload, scope: "lemma", lemmaGoal: { operation: "equation", expression: equation.expression!, goal: { kind: "one", statement: "一个根存在" } } });
    const route = proposeResearchRoute(store, { ...proposal, method: "lemma", parameters: { use: "verified_lemma" }, dependsOn: [lemma.id] }).result.route;
    assert.equal(route.status, "blocked"); coolResearchRoute(store, route.id, 1, "dependency", "所需引理还没有独立证书", [], 1000);
    const pending = store.get("claim", lemma.id)!;
    const ref = (record: typeof pending) => ({ kind: "claim" as const, id: record.id, version: record.revision, sha256: record.sha256, validityGeneration: store.head().validityGeneration });
    assert.throws(() => reopenResearchRoute(store, route.id, 2, { kind: "dependency", reason: "没有发生真实变化", sourceRefs: [ref(pending)] }, 2000), /remain blocked/);
    approve(lemma.id); assert.equal((await checkClaim(store, lemma.id, { ...scope, epochId: "e1" })).accepted, true);
    const saved = store.get("claim", lemma.id)!;
    const restored = reopenResearchRoute(store, route.id, 2, { kind: "dependency", reason: "原缺失引理已有独立数学检查和双角色审查", sourceRefs: [ref(saved)] }, 3000).result;
    assert.equal(restored.id, route.id); assert.equal(restored.status, "ready"); assert.deepEqual(restored.dependsOn, [lemma.id]);
    const basis = store.get("scope_status", domainMetadataId("routeReopening", route.id))!.data;
    assert.equal(basis.sourceRefs[0].sha256, saved.sha256); assert.equal(basis.sourceRefs[0].version, saved.revision);
    const history = store.history({ kind: "route", limit: 128 }).records.filter(record => record.id === route.id);
    assert.deepEqual(history.map(record => record.data.status), ["blocked", "cooling", "ready"]); assert.equal(history[1]!.data.reason, "所需引理还没有独立证书"); store.audit();
  } finally { store.close(); }
});
