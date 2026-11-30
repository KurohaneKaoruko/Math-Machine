import type { ClaimRevision, ProblemRevision, Review, Task } from "../domain/schemas.js";
import { ArtifactStore } from "../storage/artifacts.js";
import { cleanJson, digest } from "../storage/store.js";
import { domainRead, domainTransaction, validateDomainGraph, type DomainStore } from "../storage/domain-repository.js";
import type { ToolScope } from "../tools/registry.js";
import { ResearchStore } from "../storage/research-store.js";

export interface GateInput {
  claim: ClaimRevision; claimVersion: string | null; originalProblem: ProblemRevision; rootProblem: ProblemRevision;
  problem: ProblemRevision; answer: any; dependenciesEstablished: boolean;
  reviews: { review: Review; author: Task; witnesses: any[] }[];
  originalScope: boolean;
  validityGeneration: number;
  controlVersion: number | null;
}
export interface GateDecision {
  accepted: boolean; conflict: boolean; exact: boolean; empirical: boolean;
  gaps: string[]; checked: string[]; evidenceIds: string[]; counterexamples: any[]; originalNegation: boolean;
}
export function readGateInput(store: DomainStore, claimId: string, scope: ToolScope): GateInput {
  return domainRead(store, repo => {
    repo.assertValidity();
    const entry = repo.get<ClaimRevision>("claim", claimId), claim = entry?.data;
    if (!claim || claim.validityStatus !== "current" || claim.runId !== scope.runId || scope.runId !== repo.runId || claim.problemId !== scope.problemId || claim.branchId !== scope.branchId) throw new Error("Invalid or stale gate target");
    validateDomainGraph(repo, [["claim", claimId]]);
    const originalProblem = repo.get<ProblemRevision>("problem", claim.problemId)?.data, rootProblem = repo.get<ProblemRevision>("problem", repo.rootProblemId)?.data;
    const branch = repo.get("branch", claim.branchId)?.data;
    if (!originalProblem || !rootProblem || branch?.validityStatus !== "current" || digest([...branch.assumptions].sort()) !== digest([...scope.assumptions].sort())) throw new Error("Invalid gate original problem/assumption scope");
    const lemma = claim.scope === "lemma" ? repo.readMetadata("lemmaGoals", claimId) : null;
    const problem: ProblemRevision = lemma ? { ...originalProblem, expression: undefined, rhs: undefined, predicate: undefined, ...lemma } : originalProblem;
    for (const id of claim.evidenceIds) {
      const evidence = repo.get("evidence", id)?.data, ref = evidence && repo.artifact(evidence.artifactPath, evidence.sha256);
      if (!ref || evidence.validityStatus !== "current") throw new Error("Missing current evidence at acceptance gate");
      if (digest(new ArtifactStore(store.directory, store.sanitize).verify(ref).result) !== digest(evidence.result)) throw new Error("Gate evidence artifact/result mismatch");
    }
    const reviews = claim.reviewIds.map(id => {
      const review = repo.get<Review>("review", id)?.data, author = review && repo.get<Task>("task", review.authorTaskId)?.data;
      if (!review || !author || repo.staleTask(author.id) || author.runId !== claim.runId || author.problemId !== claim.problemId || author.branchId !== claim.branchId || author.id === claim.authorTaskId || !["skeptic", "verifier"].includes(author.role) || review.claimId !== claimId || review.claimVersion !== claim.version) throw new Error("Invalid gate review identity/scope");
      return { review, author, witnesses: repo.readMetadata("reviewWitnesses", id) ?? [] };
    });
    const semantics = (p: ProblemRevision) => cleanJson({ operation: p.operation, goal: p.goal, variables: p.variables, expression: p.expression, rhs: p.rhs, predicate: p.predicate, premises: p.premises ?? [], assumptions: [...p.assumptions].sort(), parameters: p.parameters ?? {}, parameterAssumptions: p.parameterAssumptions ?? {} });
    const originalScope = claim.scope === "original_goal" && digest(semantics(originalProblem)) === digest(semantics(rootProblem)) && digest([...branch.assumptions].sort()) === digest([...rootProblem.assumptions].sort()) && rootProblem.assumptions.length === 0;
    return { claim, claimVersion: entry!.version, originalProblem, rootProblem, problem, answer: repo.readMetadata("answers", claimId), reviews, originalScope, validityGeneration: repo.validityGeneration, controlVersion: store instanceof ResearchStore ? store.head().controlVersion : null,
      dependenciesEstablished: claim.dependsOn.every(id => { const dependency = repo.get<ClaimRevision>("claim", id)?.data; return !!dependency && dependency.kind === "established" && dependency.validityStatus === "current" && dependency.coverage.complete; }),
    };
  });
}
export function commitGateDecision(store: DomainStore, input: GateInput, decision: GateDecision, scope: ToolScope, counterexampleOnly = false) {
  const { claim, problem, reviews } = input;
  return domainTransaction(store, "acceptance_checked", { claimId: claim.id, accepted: decision.accepted, gaps: decision.gaps, evidenceIds: decision.evidenceIds, conflict: decision.conflict }, repo => {
    if (store instanceof ResearchStore) { const head = store.head(); if (head.controlVersion !== input.controlVersion || !["created", "running"].includes(head.lifecycle)) return false; }
    repo.assertValidity(input.validityGeneration);
    const current = repo.get<ClaimRevision>("claim", claim.id);
    if (!current || current.data.validityStatus !== "current" || current.data.version !== claim.version || current.version !== input.claimVersion) return false;
    if (claim.dependsOn.some(id => repo.get("claim", id)?.data.validityStatus !== "current") || [...claim.evidenceIds, ...decision.evidenceIds].some(id => repo.get("evidence", id)?.data.validityStatus !== "current") || repo.staleTask(claim.authorTaskId)) return false;
    if (counterexampleOnly && !decision.conflict) return false;
    const independentlyApproved = ["skeptic", "verifier"].every(role => reviews.some(({ review, author }) => author.role === role && review.verdict === "accepted" && review.gaps.length === 0));
    const updated = { ...current.data, evidenceIds: [...new Set([...claim.evidenceIds, ...decision.evidenceIds])], coverage: { problemVersion: problem.version, domain: JSON.stringify(problem.variables), checkedObligations: [...new Set(decision.checked)], missingObligations: decision.gaps, complete: decision.accepted }, verificationMethod: decision.exact ? "exact-check" as const : decision.empirical ? "empirical" as const : "none" as const,
      reviewStatus: decision.conflict || reviews.some(({ review }) => review.verdict === "rejected") ? "rejected" as const : decision.accepted || independentlyApproved ? "accepted" as const : "inconclusive" as const, ...(decision.accepted ? { kind: "established" as const } : {}) };
    repo.put("claim", claim.id, updated, current.version);
    for (const id of decision.evidenceIds) repo.link("claim", claim.id, "evidence", id);
    if (decision.counterexamples.length) repo.metadata("refutations", `refutation-${digest({ claimId: claim.id, version: claim.version, evidence: decision.evidenceIds })}`, {
      claimId: claim.id, claimVersion: claim.version, problemId: problem.id, branchId: scope.branchId, problemVersion: problem.version, rootProblemId: input.rootProblem.id, rootProblemVersion: input.rootProblem.version, assumptions: scope.assumptions, goalKind: problem.goal.kind,
      target: decision.originalNegation ? claim.scope === "lemma" ? "lemma" : "proposition" : "candidate", global: decision.originalNegation && input.originalScope,
      witnesses: decision.counterexamples, evidenceIds: decision.evidenceIds, verificationMethod: "exact-check", coverage: { originalDomain: input.originalScope, originalPremises: input.originalScope, originalNegation: decision.originalNegation },
    });
    if (decision.accepted) repo.metadata("acceptance", claim.id, { claimId: claim.id, problemId: claim.problemId, branchId: claim.branchId, claimVersion: claim.version, validityGeneration: repo.validityGeneration,
      claimDigest: digest(updated), problemDigest: digest(input.originalProblem), checkedObligations: updated.coverage.checkedObligations,
      reviews: reviews.map(({ review, author }) => ({ id: review.id, sha256: digest(review), authorId: author.id, role: author.role })),
      evidence: updated.evidenceIds.map(id => ({ id, sha256: digest(repo.get("evidence", id)!.data) })),
    });
    const author = repo.get("task", claim.authorTaskId);
    if (author) repo.put("task", author.data.id, { ...author.data, taskOutcome: decision.accepted ? "established" : decision.originalNegation && decision.counterexamples.length ? "refuted" : "partial" }, author.version);
    if (decision.conflict) {
      repo.metadata("conflicts", `conflict-${digest({ claimId: claim.id, version: claim.version, evidenceIds: decision.evidenceIds })}`, { claimId: claim.id, claimVersion: claim.version, problemId: problem.id, branchId: scope.branchId, evidenceIds: decision.evidenceIds, reason: "independently_checked_counterexample", resolved: false });
      repo.invalidate(claim.id, "independently_checked_counterexample");
    }
    return true;
  });
}
