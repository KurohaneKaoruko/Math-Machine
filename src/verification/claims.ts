import { randomUUID } from "node:crypto";
import { compile } from "@earendil-works/pi-schema";
import { CandidateSubmissionSchema, ReviewSubmissionSchema, type CandidateSubmission, type ReviewSubmission } from "../agents/roles.js";
import { parseRecord, type ClaimRevision, type Task } from "../domain/schemas.js";
import { ArtifactStore } from "../storage/artifacts.js";
import { RunStore, digest, cleanJson } from "../storage/store.js";
import { requireTaskScope, validateProofGraph } from "./graph.js";
import { invalidateState } from "./invalidation.js";
import { GOAL_OBLIGATIONS } from "../domain/problems.js";
import { fault } from "../runtime/fault.js";

/** 模型提交与可信状态严格分开；稳定动作键使重复工具调用幂等。 */
export function submitCandidate(store: RunStore, task: Task, payload: CandidateSubmission): { id: string } {
  if (task.role !== "solver" || !compile(CandidateSubmissionSchema).check(payload)) throw new Error("Invalid candidate submission or role permission");
  const state = store.snapshot(), branch = state.branches.find((b: any) => b.id === task.branchId);
  requireTaskScope(state, task); validateProofGraph(state);
  if (!branch || branch.problemId !== task.problemId || branch.validityStatus !== "current") throw new Error("Stale candidate input");
  if (digest(payload.conditions.slice().sort()) !== digest(branch.assumptions.slice().sort())) throw new Error("Candidate conditions must match the explicit branch assumptions");
  const artifacts = new ArtifactStore(store.directory, store.sanitize);
  for (const id of payload.evidenceIds) {
    const e = state.evidence.find((e: any) => e.id === id);
    if (!e || e.runId !== task.runId || e.problemId !== task.problemId || e.branchId !== task.branchId || e.validityStatus !== "current") throw new Error(`Invalid evidence reference: ${id}`);
    const ref = state.artifacts.find((r: any) => r.path === e.artifactPath && r.sha256 === e.sha256);
    if (!ref || digest(artifacts.verify(ref).result) !== digest(e.result)) throw new Error(`Invalid evidence artifact: ${id}`);
  }
  for (const id of payload.dependsOn) {
    const c = state.claims.find((c: any) => c.id === id);
    if (!c || c.runId !== task.runId || c.problemId !== task.problemId || c.branchId !== task.branchId || c.validityStatus !== "current") throw new Error(`Invalid claim dependency: ${id}`);
  }
  const key = digest({ taskId: task.id, inputDigest: task.inputDigest, payload });
  const existing = state.actions?.find((a: any) => a.key === key);
  if (existing) { store.update("duplicate_domain_action", { taskId: task.id, outputId: existing.outputId }, () => {}); return { id: existing.outputId }; }
  const problem = state.problems.find((p: any) => p.id === task.problemId);
  const parent = payload.revisionOf && state.claims.find((c: any) => c.id === payload.revisionOf);
  if (payload.lemmaGoal && payload.scope !== "lemma") throw new Error("A lemma goal cannot replace the original goal");
  if (payload.revisionOf && (!parent || parent.runId !== task.runId || parent.problemId !== task.problemId || parent.branchId !== task.branchId)) throw new Error("Invalid claim revision parent");
  const id = `claim-${randomUUID()}`;
  const claim = parseRecord("ClaimRevision", { schemaVersion: 1, id, runId: task.runId, problemId: task.problemId, branchId: task.branchId,
    version: parent ? parent.version + 1 : 1, ...(parent ? { parentId: parent.id } : {}), authorTaskId: task.id, statement: payload.statement, derivation: payload.derivation, conditions: payload.conditions,
    scope: payload.scope, kind: payload.kind, dependsOn: payload.dependsOn, evidenceIds: payload.evidenceIds, reviewIds: [],
    verificationMethod: "none", coverage: { problemVersion: problem.version, domain: JSON.stringify(problem.variables), checkedObligations: [], missingObligations: problem.goal.obligations, complete: false }, reviewStatus: "pending", validityStatus: "current" });
  validateProofGraph({ ...state, claims: [...state.claims, claim] });
  store.update("candidate_submitted", { taskId: task.id, claimId: id }, s => {
    if (parent) invalidateState(s, [parent.id], `superseded_by:${id}`);
    s.claims.push(claim); s.answers ??= {}; s.answers[id] = cleanJson({ values: payload.values ?? [], solutionKind: payload.solutionKind ?? "finite" });
    if (payload.lemmaGoal) { s.lemmaGoals ??= {}; s.lemmaGoals[id] = cleanJson({ ...payload.lemmaGoal, goal: { ...payload.lemmaGoal.goal, obligations: GOAL_OBLIGATIONS[payload.lemmaGoal.goal.kind] } }); }
    s.actions ??= []; s.actions.push({ key, outputId: id });
    s.candidateFingerprints ??= [];
    const fingerprint = digest({ branchId: task.branchId, ...payload, revisionOf: null, evidenceIds: payload.evidenceIds.slice().sort() });
    const repeat = s.candidateFingerprints.find((f: any) => f.fingerprint === fingerprint);
    if (repeat) { repeat.count++; repeat.claimIds.push(id); } else s.candidateFingerprints.push({ fingerprint, count: 1, claimIds: [id] });
    if (payload.research) { s.researchEntries ??= []; s.researchEntries.push({ claimId: id, authorTaskId: task.id, problemId: task.problemId, branchId: task.branchId, ...payload.research }); }
    const t = s.tasks.find((t: any) => t.id === task.id); t.outputIds.push(id); t.taskOutcome = "candidate_submitted";
  });
  fault("candidate_committed");
  return { id };
}

export function submitReview(store: RunStore, task: Task, payload: ReviewSubmission): { id: string } {
  if (!["skeptic", "verifier"].includes(task.role) || !compile(ReviewSubmissionSchema).check(payload)) throw new Error("Invalid review submission or role permission");
  const state = store.snapshot(), claim = state.claims.find((c: any) => c.id === payload.claimId);
  requireTaskScope(state, task); validateProofGraph(state);
  if (!claim || claim.runId !== task.runId || claim.problemId !== task.problemId || claim.branchId !== task.branchId) throw new Error("Invalid review target");
  for (const id of payload.counterexampleEvidenceIds) {
    const e = state.evidence.find((e: any) => e.id === id);
    if (!e || e.branchId !== task.branchId || e.problemId !== task.problemId || e.validityStatus !== "current") throw new Error("Invalid counterexample evidence reference");
  }
  const key = digest({ taskId: task.id, inputDigest: task.inputDigest, payload });
  const existing = state.actions?.find((a: any) => a.key === key);
  if (existing) return { id: existing.outputId };
  const id = `review-${randomUUID()}`;
  const { counterexamples, ...fields } = payload;
  const review = parseRecord("Review", { schemaVersion: 1, id, runId: task.runId, problemId: task.problemId, branchId: task.branchId, authorTaskId: task.id, claimVersion: claim.version, ...fields });
  store.update("review_submitted", { taskId: task.id, claimId: claim.id, reviewId: id }, s => {
    s.reviews.push(review); s.reviewWitnesses ??= {}; s.reviewWitnesses[id] = counterexamples ?? [];
    s.claims.find((c: any) => c.id === claim.id).reviewIds.push(id);
    s.actions ??= []; s.actions.push({ key, outputId: id });
    s.tasks.find((t: any) => t.id === task.id).outputIds.push(id);
  });
  return { id };
}
