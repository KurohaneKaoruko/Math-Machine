import { parseResearchRecord, type ProgressDelta, type ResearchRoute } from "../domain/research.js";
import { ArtifactStore } from "../storage/artifacts.js";
import { domainMetadataId } from "../storage/domain-keys.js";
import { ResearchStore, type ResearchTransaction } from "../storage/research-store.js";
import { digest } from "../storage/store.js";
import { evidenceFingerprint } from "../verification/fingerprints.js";
import { assertResearchValidity, researchRecordCurrent } from "./validity.js";

type ProgressView = Pick<ResearchTransaction, "head" | "get">;
export function obligationCovered(tx: ProgressView, problemId: string, branchId: string, obligation: string) {
  const receipt = tx.get("scope_status", domainMetadataId("obligation", digest({ problemId, branchId, obligation })))?.data;
  if (!receipt || !researchRecordCurrent(tx, "claim", receipt.claimId)) return false;
  const claim = tx.get("claim", receipt.claimId)!.data;
  return claim.version === receipt.claimVersion && claim.scope === "original_goal" && claim.kind === "established" && claim.coverage.complete && claim.coverage.checkedObligations.includes(obligation);
}
export interface ProgressInput { epochId: string; routeId: string; evidenceIds: string[]; claimIds: string[]; refutationIds: string[]; batchKey?: string; final?: boolean }
/** 主机在检查点提交有限产物集合；新增性来自语义指纹，绝非随机 ID、心跳或调用数量。 */
export function recordResearchProgress(store: ResearchStore, input: ProgressInput, now = Date.now()) {
  const all = [...input.evidenceIds, ...input.claimIds, ...input.refutationIds];
  if (all.length > 64 || new Set(all).size !== all.length || !Number.isSafeInteger(now) || now < 0) throw new Error("Invalid research progress working set/time");
  return store.transact("research_progress_recorded", input, tx => {
    assertResearchValidity(tx);
    const epoch = tx.get("epoch", input.epochId)?.data, saved = tx.get<ResearchRoute>("route", input.routeId), route = saved?.data;
    if (!epoch || !route || route.runId !== tx.head.runId || epoch.runId !== tx.head.runId || epoch.branchId !== route.branchId || epoch.routeId && epoch.routeId !== route.id || !["created", "running"].includes(tx.head.lifecycle)) throw new Error("Invalid research progress epoch/route scope");
    const problem = tx.get("problem", route.problemId)?.data, branch = tx.get("branch", route.branchId)?.data;
    if (!problem || branch?.validityStatus !== "current") throw new Error("Invalid research progress problem/branch");
    const scope = { runId: tx.head.runId, problemId: route.problemId, branchId: route.branchId };
    const requireScope = (data: any) => { if (!data || Object.entries(scope).some(([key, value]) => data[key] !== value)) throw new Error("Invalid research progress source scope"); };
    const first = (category: string, signature: string, sourceId: string) => {
      const id = `progress-${digest({ ...scope, category, signature })}`; if (tx.get("fingerprint", id)) return false;
      tx.put("fingerprint", id, { ...scope, category, signature, sourceId, epochId: input.epochId }, 0); return true;
    };
    const newEvidenceIds: string[] = [], establishedClaimIds: string[] = [], refutationIds: string[] = [], resolvedObligations: string[] = [];
    for (const id of input.evidenceIds) {
      const evidence = tx.get("evidence", id)?.data; requireScope(evidence);
      if (!researchRecordCurrent(tx, "evidence", id)) continue;
      const attempt = tx.get("attempt", evidence.attemptId)?.data, ref = tx.get("artifact", `artifact-${evidence.sha256}`)?.data;
      if (!attempt || attempt.origin !== "real_tool" || attempt.executionStatus !== "succeeded" || !ref || ref.path !== evidence.artifactPath || digest(new ArtifactStore(store.directory, store.sanitize).verify(ref).result) !== digest(evidence.result)) throw new Error("Invalid research progress actual evidence binding");
      if (first("valid_evidence", evidenceFingerprint(evidence), id)) newEvidenceIds.push(id);
    }
    const priorCoverage = new Set<string>(problem.goal.obligations.filter((obligation: string) => obligationCovered(tx, route.problemId, route.branchId, obligation)));
    for (const id of input.claimIds) {
      const claim = tx.get("claim", id)?.data; requireScope(claim);
      if (!researchRecordCurrent(tx, "claim", id) || claim.kind !== "established" || !claim.coverage.complete) continue;
      const receipt = tx.get("scope_status", domainMetadataId("acceptance", id))?.data.value;
      if (receipt?.claimVersion !== claim.version) throw new Error("Missing independently checked acceptance receipt");
      const signature = tx.get("scope_status", domainMetadataId("candidateKeys", id))?.data.value.fingerprint;
      if (!signature) throw new Error("Missing structural candidate fingerprint");
      if (claim.scope === "lemma" && first("established_lemma", signature, id)) establishedClaimIds.push(id);
      if (claim.scope === "original_goal" && digest([...claim.conditions].sort()) === digest([...branch.assumptions].sort())) {
        for (const obligation of problem.goal.obligations as string[]) if (claim.coverage.checkedObligations.includes(obligation) && !priorCoverage.has(obligation)) {
          const key = domainMetadataId("obligation", digest({ problemId: route.problemId, branchId: route.branchId, obligation }));
          tx.put("scope_status", key, { ...scope, category: "obligation_coverage", obligation, claimId: id, claimVersion: claim.version, validityGeneration: tx.head.validityGeneration });
          priorCoverage.add(obligation); resolvedObligations.push(obligation);
        }
      }
    }
    for (const id of input.refutationIds) {
      const record = tx.get("scope_status", id), refutation = record?.data.name === "refutations" ? record.data.value : null; requireScope(refutation && { runId: tx.head.runId, ...refutation });
      if (refutation.verificationMethod !== "exact-check" || !refutation.evidenceIds?.length || refutation.evidenceIds.some((id: string) => !researchRecordCurrent(tx, "evidence", id))) continue;
      if (first("verified_counterexample", digest({ target: refutation.target, assumptions: refutation.assumptions, witnesses: refutation.witnesses }), id)) refutationIds.push(id);
    }
    const substantive = [newEvidenceIds, establishedClaimIds, resolvedObligations, refutationIds].some(ids => ids.length);
    const identity = { epochId: input.epochId, routeId: input.routeId, ...(input.batchKey ? { batchKey: input.batchKey } : {}) };
    const delta = parseResearchRecord("ProgressDelta", { schemaVersion: 1, ...scope, id: `progress-${digest(identity)}`, epochId: input.epochId, routeId: input.routeId, newEvidenceIds, establishedClaimIds, resolvedObligations, refutationIds, remainingObligations: problem.goal.obligations.filter((obligation: string) => !priorCoverage.has(obligation)), substantive } as ProgressDelta);
    tx.put("progress", delta.id, delta, 0);
    const key = domainMetadataId("epochProgress", digest({ epochId: input.epochId, routeId: route.id })), prior = tx.get("scope_status", key);
    if (prior?.data.finalized) throw new Error("Research epoch progress already finalized");
    const epochSubstantive = substantive || prior?.data.substantive === true;
    tx.put("scope_status", key, { ...scope, epochId: input.epochId, routeId: route.id, substantive: epochSubstantive, finalized: input.final !== false });
    if (input.final !== false || substantive) tx.put("route", route.id, parseResearchRecord("ResearchRoute", { ...route, stagnantRounds: input.final === false ? route.stagnantRounds : epochSubstantive ? 0 : route.stagnantRounds + 1, lastProgressAt: substantive ? new Date(now).toISOString() : route.lastProgressAt }), saved!.revision);
    if (substantive) tx.head.lastProgressAt = new Date(now).toISOString();
    return delta;
  }, { actionKey: `progress:${digest({ epochId: input.epochId, routeId: input.routeId, batchKey: input.batchKey ?? null })}` });
}
