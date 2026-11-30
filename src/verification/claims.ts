import { randomUUID } from "node:crypto";
import { compile } from "@earendil-works/pi-schema";
import { CandidateSubmissionSchema, ReviewSubmissionSchema, type CandidateSubmission, type ReviewSubmission } from "../agents/roles.js";
import { parseRecord, type ClaimRevision, type Task } from "../domain/schemas.js";
import { ArtifactStore } from "../storage/artifacts.js";
import { digest, cleanJson } from "../storage/store.js";
import { domainTransaction, requireDomainTask, validateDomainGraph, type DomainStore } from "../storage/domain-repository.js";
import { GOAL_OBLIGATIONS } from "../domain/problems.js";
import { fault } from "../runtime/fault.js";
import { candidateFingerprint } from "./fingerprints.js";

/** 模型提交与可信状态严格分开；稳定动作键使重复工具调用幂等。 */
export function submitCandidate(store: DomainStore, task: Task, payload: CandidateSubmission): { id: string } {
  if (task.role !== "solver" || !compile(CandidateSubmissionSchema).check(payload)) throw new Error("Invalid candidate submission or role permission");
  let created = false;
  const result = domainTransaction(store, "candidate_submitted", { taskId: task.id }, repository => {
  const { problem: problemEntry, branch: branchEntry } = requireDomainTask(repository, task), branch = branchEntry.data;
  validateDomainGraph(repository, [["task", task.id]]);
  if (!branch || branch.problemId !== task.problemId || branch.validityStatus !== "current") throw new Error("Stale candidate input");
  if (digest(payload.conditions.slice().sort()) !== digest(branch.assumptions.slice().sort())) throw new Error("Candidate conditions must match the explicit branch assumptions");
  const artifacts = new ArtifactStore(store.directory, store.sanitize);
  for (const id of payload.evidenceIds) {
      const e = repository.get("evidence", id)?.data;
    if (!e || e.runId !== task.runId || e.problemId !== task.problemId || e.branchId !== task.branchId || e.validityStatus !== "current") throw new Error(`Invalid evidence reference: ${id}`);
    const ref = repository.artifact(e.artifactPath, e.sha256);
    if (!ref || digest(artifacts.verify(ref).result) !== digest(e.result)) throw new Error(`Invalid evidence artifact: ${id}`);
  }
  for (const id of payload.dependsOn) {
    const c = repository.get("claim", id)?.data;
    if (!c || c.runId !== task.runId || c.problemId !== task.problemId || c.branchId !== task.branchId || c.validityStatus !== "current") throw new Error(`Invalid claim dependency: ${id}`);
  }
  const key = digest({ taskId: task.id, inputDigest: task.inputDigest, payload });
  const existing = repository.action(key);
  if (existing) return { id: existing.outputId };
  const problem = problemEntry.data;
  const parent = payload.revisionOf ? repository.get("claim", payload.revisionOf)?.data : null;
  if (payload.lemmaGoal && payload.scope !== "lemma") throw new Error("A lemma goal cannot replace the original goal");
  if (payload.revisionOf && (!parent || parent.runId !== task.runId || parent.problemId !== task.problemId || parent.branchId !== task.branchId)) throw new Error("Invalid claim revision parent");
  const id = `claim-${randomUUID()}`;
  const claim = parseRecord("ClaimRevision", { schemaVersion: 1, id, runId: task.runId, problemId: task.problemId, branchId: task.branchId,
    version: parent ? parent.version + 1 : 1, ...(parent ? { parentId: parent.id } : {}), authorTaskId: task.id, statement: payload.statement, derivation: payload.derivation, conditions: payload.conditions,
    scope: payload.scope, kind: payload.kind, dependsOn: payload.dependsOn, evidenceIds: payload.evidenceIds, reviewIds: [],
    verificationMethod: "none", coverage: { problemVersion: problem.version, domain: JSON.stringify(problem.variables), checkedObligations: [], missingObligations: problem.goal.obligations, complete: false }, reviewStatus: "pending", validityStatus: "current" });
    if (parent) repository.invalidate(parent.id, `superseded_by:${id}`);
    repository.put("claim", id, claim, null);
    repository.metadata("answers", id, cleanJson({ values: payload.values ?? [], solutionKind: payload.solutionKind ?? "finite" }));
    if (payload.lemmaGoal) repository.metadata("lemmaGoals", id, cleanJson({ ...payload.lemmaGoal, goal: { ...payload.lemmaGoal.goal, obligations: GOAL_OBLIGATIONS[payload.lemmaGoal.goal.kind] } }));
    repository.saveAction(key, id);
     const fingerprint = candidateFingerprint(repository, problem, branch, payload);
     repository.fingerprint(fingerprint, id);
     repository.metadata("candidateKeys", id, { fingerprint });
    if (payload.research) repository.metadata("researchEntries", id, { claimId: id, authorTaskId: task.id, problemId: task.problemId, branchId: task.branchId, ...payload.research });
    const t = repository.get("task", task.id)!;
    repository.put("task", task.id, { ...t.data, outputIds: [...t.data.outputIds, id], taskOutcome: "candidate_submitted" }, t.version);
    repository.link("claim", id, "task", task.id);
    for (const dependency of payload.dependsOn) repository.link("claim", id, "claim", dependency);
    for (const evidence of payload.evidenceIds) repository.link("claim", id, "evidence", evidence);
    validateDomainGraph(repository, [["claim", id]]); created = true;
    return { id };
  });
  if (created) fault("candidate_committed");
  return result;
}

export function submitReview(store: DomainStore, task: Task, payload: ReviewSubmission): { id: string } {
  if (!["skeptic", "verifier"].includes(task.role) || !compile(ReviewSubmissionSchema).check(payload)) throw new Error("Invalid review submission or role permission");
  return domainTransaction(store, "review_submitted", { taskId: task.id, claimId: payload.claimId }, repository => {
  requireDomainTask(repository, task); validateDomainGraph(repository, [["task", task.id]]);
  const claimEntry = repository.get("claim", payload.claimId), claim = claimEntry?.data;
  if (!claim || claim.runId !== task.runId || claim.problemId !== task.problemId || claim.branchId !== task.branchId) throw new Error("Invalid review target");
  for (const id of payload.counterexampleEvidenceIds) {
    const e = repository.get("evidence", id)?.data;
    if (!e || e.branchId !== task.branchId || e.problemId !== task.problemId || e.validityStatus !== "current") throw new Error("Invalid counterexample evidence reference");
  }
  const key = digest({ taskId: task.id, inputDigest: task.inputDigest, payload });
  const existing = repository.action(key);
  if (existing) return { id: existing.outputId };
  const id = `review-${randomUUID()}`;
  const { counterexamples, ...fields } = payload;
  const review = parseRecord("Review", { schemaVersion: 1, id, runId: task.runId, problemId: task.problemId, branchId: task.branchId, authorTaskId: task.id, claimVersion: claim.version, ...fields });
    repository.put("review", id, review, null); repository.metadata("reviewWitnesses", id, counterexamples ?? []);
    repository.put("claim", claim.id, { ...claim, reviewIds: [...claim.reviewIds, id] }, claimEntry!.version);
    repository.saveAction(key, id);
    const t = repository.get("task", task.id)!;
    repository.put("task", task.id, { ...t.data, outputIds: [...t.data.outputIds, id] }, t.version);
    validateDomainGraph(repository, [["claim", claim.id]]);
    return { id };
  });
}
