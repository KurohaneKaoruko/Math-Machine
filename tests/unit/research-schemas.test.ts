import assert from "node:assert/strict";
import test from "node:test";
import { compile } from "@earendil-works/pi-schema";
import { parseResearchRecord, researchSchemas, validateResearchScope, type ResearchRecords } from "../../src/domain/research.js";
import { createProblem } from "../../src/domain/problems.js";
import { equation } from "../fixtures/problems.js";

const now = "2026-11-30T00:00:00.000Z", sha256 = "a".repeat(64);
const base = { schemaVersion: 1 as const, runId: "run-1" }, scope = { ...base, problemId: "problem-1", branchId: "branch-1" };
const source = { kind: "task" as const, id: "task-1", version: 1, sha256, validityGeneration: 0 };
const limits = { planningRounds: null, modelRequests: null, toolExecutions: null, tokens: null, timeMs: null, costUsd: null };
const usage = { planningRounds: 0, modelRequests: 0, toolExecutions: 0, tokens: 0, timeMs: 0.5, costUsd: 0 };
const route: ResearchRecords["ResearchRoute"] = { ...scope, id: "route-1", problemVersion: 1, goal: "寻找原方程全部实根", method: "direct", parameters: {}, assumptions: [], dependsOn: [], fingerprint: sha256, status: "ready", reason: "初始研究", parentRouteId: null, reopenCondition: null, createdOrdinal: 0, lastSelectedOrdinal: 0, attempts: 0, stagnantRounds: 0, nextWakeAt: null, lastProgressAt: null };
const head: ResearchRecords["ResearchHead"] = { schemaVersion: 2, runId: "run-1", stateVersion: 0, identity: {}, execution: "continuous", lifecycle: "created", mathematicalOutcome: "unresolved", terminationReason: null, suspensionReason: null, rootProblemId: "problem-1", epochNumber: 0, currentEpochId: null, selectionOrdinal: 0, controlVersion: 0, validityGeneration: 0, authorizationVersion: 0, configurationDigest: sha256, lastCommitHash: "0".repeat(64), nextWakeAt: null, lastProgressAt: null, clock: { activeMs: 0, runningSince: null }, counts: { records: 0, revisions: 0, epochs: 0, routes: 0, tasks: 0, claims: 0, evidence: 0 } };
const fixtures: ResearchRecords = {
  ResearchEpoch: { ...scope, id: "epoch-1", number: 1, routeId: "route-1", phase: "created", planId: null, openedAt: now, closedAt: null, planningRounds: 0, modelRequests: 0, toolExecutions: 0, activeMs: 0 },
  ResearchRoute: route,
  AgendaItem: { ...scope, id: "agenda-1", routeId: "route-1", obligation: "全部解完整性", dependsOn: [], sourceRefs: [source], status: "ready", priority: 10, createdOrdinal: 0, lastSelectedOrdinal: 0 },
  ProgressDelta: { ...scope, id: "progress-1", epochId: "epoch-1", routeId: "route-1", newEvidenceIds: [], establishedClaimIds: [], resolvedObligations: [], refutationIds: [], remainingObligations: ["completeness"], substantive: false },
  PublicResearchNote: { ...scope, id: "note-1", epochId: "epoch-1", routeId: "route-1", authorTaskId: "task-1", category: "failure", summary: "缺少零参数情形", scope: "本分支", sourceRefs: [source], validityGeneration: 0, createdAt: now },
  ResearchBlocker: { ...base, id: "blocker-1", kind: "resource", reason: "累计额度不足", requiredAction: "明确补充授权", affectedIds: ["route-1"], sourceRefs: [], createdAt: now },
  ResourceGrant: { ...base, grantId: "grant-1", expectedVersion: 0, budget: { global: limits, branch: limits } },
  ResearchHead: head,
  ResearchSnapshot: { ...head, originalProblem: createProblem(equation, "run-1", "research"), branches: [], tasks: [], claims: [], routes: [route], notes: [], blockers: [], usage: { global: usage, currentEpoch: usage }, history: { count: 0, cursor: null }, remainingObligations: [], coverageTruncated: false, validityPending: false },
};

for (const kind of Object.keys(fixtures) as (keyof ResearchRecords)[]) {
  test(`${kind}: validates an isolated versioned research record`, () => {
    assert.deepEqual(parseResearchRecord(kind, fixtures[kind]), fixtures[kind]);
    assert.notEqual(parseResearchRecord(kind, fixtures[kind]), fixtures[kind]);
    assert.equal(compile(researchSchemas[kind]).check(fixtures[kind]), true);
    for (const patch of [{ schemaVersion: 99 }, { runId: "../escape" }, { invented: true }]) assert.throws(() => parseResearchRecord(kind, { ...fixtures[kind], ...patch }), new RegExp(kind));
    const missing = { ...fixtures[kind] } as Record<string, unknown>; delete missing.runId;
    assert.throws(() => parseResearchRecord(kind, missing), new RegExp(kind));
  });
}
test("research records reject invalid phases, states, private fields and fake progress", () => {
  assert.throws(() => parseResearchRecord("ResearchEpoch", { ...fixtures.ResearchEpoch, phase: "solved" }));
  assert.throws(() => parseResearchRecord("ResearchHead", { ...head, lifecycle: "thinking_forever" }));
  assert.throws(() => parseResearchRecord("ResearchRoute", { ...route, status: "proved" }));
  assert.throws(() => parseResearchRecord("PublicResearchNote", { ...fixtures.PublicResearchNote, thinking: "private" }));
  assert.throws(() => parseResearchRecord("PublicResearchNote", { ...fixtures.PublicResearchNote, sourceRefs: [] }));
  assert.throws(() => parseResearchRecord("ProgressDelta", { ...fixtures.ProgressDelta, substantive: true }));
  assert.throws(() => parseResearchRecord("ResourceGrant", { ...base, grantId: "g", expectedVersion: 0 }));
});
test("research scope cannot cross run, interpretation or assumptions branch", () => {
  validateResearchScope(scope, scope);
  for (const key of ["runId", "problemId", "branchId"]) assert.throws(() => validateResearchScope({ ...scope, [key]: "other" }, scope), /scope/);
});
