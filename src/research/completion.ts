import type { ClaimRevision, ProblemRevision } from "../domain/schemas.js";
import { domainMetadataId } from "../storage/domain-keys.js";
import { ArtifactStore } from "../storage/artifacts.js";
import { ResearchStore } from "../storage/research-store.js";
import { cleanJson, digest } from "../storage/store.js";
import { readGateInput } from "../verification/gate-repository.js";
import { domainRead, validateDomainGraph } from "../storage/domain-repository.js";
import { assertResearchValidity } from "./validity.js";
import { SEMANTIC_COVERAGE_ID, type SemanticCoverage } from "./semantics.js";
import { transitionResearchClock } from "./clock.js";
import { assertResearchLifecycle } from "./lifecycle.js";

export interface ResearchCompletion {
  complete: boolean; mathematicalOutcome: "unresolved" | "partial" | "established" | "refuted";
  stateVersion: number; validityGeneration: number; rootProblemId: string;
  claims: string[]; refutationId: string | null; remainingBranches: string[]; uncovered: number;
}
function acceptedClosure(store: ResearchStore, claimId: string, maximum: number) {
  const visited = new Set<string>();
  const visit = (id: string): boolean => {
    if (visited.has(id)) return true; if (visited.size >= maximum) return false; visited.add(id);
    const claim = store.get<ClaimRevision>("claim", id)?.data;
    if (!claim || claim.kind !== "established" || claim.validityStatus !== "current" || !claim.coverage.complete || claim.verificationMethod !== "exact-check") return false;
    const receipt = store.get("scope_status", domainMetadataId("acceptance", id))?.data.value, branch = store.get("branch", claim.branchId)?.data;
    if (!receipt || receipt.claimDigest !== digest(claim) || receipt.claimVersion !== claim.version || !branch) return false;
    const input = readGateInput(store, id, { runId: claim.runId, problemId: claim.problemId, branchId: claim.branchId, taskId: claim.authorTaskId, allowedTools: [], assumptions: branch.assumptions, seed: 1 });
    if (receipt.problemDigest !== digest(input.originalProblem) || !input.dependenciesEstablished || input.problem.goal.kind === "explore" || input.problem.goal.obligations.some(obligation => !claim.coverage.checkedObligations.includes(obligation))) return false;
    if (!["skeptic", "verifier"].every(role => input.reviews.some(({ review, author }) => author.role === role && review.verdict === "accepted" && review.gaps.length === 0 && receipt.reviews?.some((saved: any) => saved.id === review.id && saved.sha256 === digest(review) && saved.authorId === author.id)))) return false;
    if (claim.evidenceIds.some(evidenceId => !receipt.evidence?.some((saved: any) => saved.id === evidenceId && saved.sha256 === digest(store.get("evidence", evidenceId)!.data)))) return false;
    return claim.dependsOn.every(visit);
  };
  return visit(claimId);
}
/** 无模型、无 worker：只核对已有独立接受收据和当前证明闭包，绝不将摘要当作证书。 */
export function evaluateResearchCompletion(store: ResearchStore): ResearchCompletion {
  const head = store.head(), coverage = store.get<SemanticCoverage>("scope_status", SEMANTIC_COVERAGE_ID)?.data;
  const root = store.get<ProblemRevision>("problem", head.rootProblemId);
  if (!root || !coverage || coverage.rootDigest !== root.sha256 || coverage.configurationDigest !== head.configurationDigest) throw new Error("Missing or inconsistent required semantic coverage");
  store.readView(view => assertResearchValidity({ head: view.head(), get: view.get }));
  const result: ResearchCompletion = { complete: false, mathematicalOutcome: "unresolved", stateVersion: head.stateVersion, validityGeneration: head.validityGeneration, rootProblemId: root.id, claims: [], refutationId: null, remainingBranches: [], uncovered: coverage.uncovered };
  const policy = store.get("authorization", `authorization-${head.authorizationVersion}`)!.data.policy;
  const rows = store.db.prepare("SELECT id FROM records INDEXED BY decisive_refutations WHERE kind='scope_status' AND json_extract(data,'$.name')='refutations' AND json_extract(data,'$.value.global')=1 ORDER BY sequence DESC,id LIMIT 8").all() as unknown as { id: string }[];
  for (const row of rows) {
    const record = store.get("scope_status", row.id)!, refutation = record.data.value;
    if (refutation.rootProblemId !== root.id || refutation.problemId !== root.id || refutation.rootProblemVersion !== root.data.version || refutation.problemVersion !== root.data.version || refutation.target !== "proposition" || refutation.goalKind !== root.data.goal.kind || !refutation.coverage?.originalDomain || !refutation.coverage?.originalPremises || !refutation.coverage?.originalNegation || digest(refutation.assumptions) !== digest(root.data.assumptions) || !refutation.witnesses?.length || !refutation.evidenceIds?.length) continue;
    const valid = domainRead(store, repo => {
      if (refutation.evidenceIds.some((id: string) => repo.get("evidence", id)?.data.validityStatus !== "current")) return false;
      validateDomainGraph(repo, refutation.evidenceIds.map((id: string) => ["evidence", id] as const));
      return refutation.evidenceIds.every((id: string) => {
        const evidence = repo.get("evidence", id)?.data, artifact = evidence && repo.artifact(evidence.artifactPath, evidence.sha256);
        return evidence?.validityStatus === "current" && evidence.problemId === root.id && evidence.branchId === refutation.branchId && !!artifact && digest(new ArtifactStore(store.directory, store.sanitize).verify(artifact).result) === digest(evidence.result);
      });
    });
    if (valid) return { ...result, complete: true, mathematicalOutcome: "refuted", refutationId: record.id };
  }
  for (const leaf of coverage.leaves) {
    const problem = store.get<ProblemRevision>("problem", leaf.problemId), branch = store.get("branch", leaf.branchId)?.data;
    if (!problem || digest(problem.data) !== leaf.problemDigest || !branch || branch.problemId !== leaf.problemId || digest(branch.assumptions) !== digest(leaf.assumptions)) throw new Error("Research semantic leaf integrity mismatch");
    const claims = store.db.prepare("SELECT id FROM records INDEXED BY claims_completion WHERE kind='claim' AND problem_id=? AND branch_id=? AND json_extract(data,'$.scope')='original_goal' AND json_extract(data,'$.kind')='established' AND json_extract(data,'$.validityStatus')='current' AND json_extract(data,'$.coverage.complete')=1 ORDER BY sequence DESC,id LIMIT 8").all(leaf.problemId, leaf.branchId) as unknown as { id: string }[];
    const accepted = branch.validityStatus === "current" && problem.data.goal.kind !== "explore" ? claims.find(row => acceptedClosure(store, row.id, policy.context.maxRecords)) : undefined;
    if (accepted) result.claims.push(accepted.id); else result.remainingBranches.push(leaf.branchId);
  }
  result.complete = result.remainingBranches.length === 0 && coverage.uncovered === 0 && coverage.questions.length === 0 && coverage.leaves.length === coverage.total && coverage.total > 0 && root.data.goal.kind !== "explore";
  result.mathematicalOutcome = result.complete ? "established" : result.claims.length ? "partial" : "unresolved";
  return result;
}
export function commitResearchCompletion(store: ResearchStore, now = Date.now()) {
  const decision = evaluateResearchCompletion(store);
  if (!decision.complete) {
    const head = store.head();
    if (["created", "running"].includes(head.lifecycle) && head.mathematicalOutcome !== decision.mathematicalOutcome) store.transact("research_partial_outcome_updated", { mathematicalOutcome: decision.mathematicalOutcome }, tx => { tx.head.mathematicalOutcome = decision.mathematicalOutcome; assertResearchLifecycle(tx.head); }, { expectedStateVersion: decision.stateVersion });
    return decision;
  }
  const head = store.head(); if (head.lifecycle === "completed") return decision;
  if (!["created", "running"].includes(head.lifecycle)) return { ...decision, complete: false };
  store.transact("research_globally_completed", cleanJson(decision), tx => {
    assertResearchValidity(tx, decision.validityGeneration);
    if (!["created", "running"].includes(tx.head.lifecycle)) throw new Error("Research completion lost lifecycle ordering");
    transitionResearchClock(tx, false, tx.head.currentEpochId, now);
    tx.put("scope_status", "global-completion", { ...decision, completedAt: new Date(now).toISOString(), acceptedAtStateVersion: tx.head.stateVersion }, 0);
    tx.head.lifecycle = "completed"; tx.head.mathematicalOutcome = decision.mathematicalOutcome; tx.head.terminationReason = decision.mathematicalOutcome === "refuted" ? "original_proposition_refuted" : "original_goal_established"; tx.head.suspensionReason = null; tx.head.nextWakeAt = null; assertResearchLifecycle(tx.head);
  }, { expectedStateVersion: decision.stateVersion });
  return decision;
}
