import { RunStore } from "../storage/store.js";

/** 在调用方同一个事务内撤销当前性；历史正文、执行状态和旧审查不覆盖。 */
export function invalidateState(state: any, rootIds: string[], reason: string, withdrawn = false) {
  const affected = new Set(rootIds), staleTasks = new Set<string>();
  let changed = true;
  while (changed) {
    changed = false;
    const add = (id: string) => { if (!affected.has(id)) { affected.add(id); changed = true; } };
    for (const task of state.tasks ?? []) {
      if (affected.has(task.id) || [...task.dependsOn, ...task.inputEvidenceIds].some(id => affected.has(id))) { staleTasks.add(task.id); add(task.id); }
    }
    for (const e of state.evidence ?? []) if (staleTasks.has(e.sourceTaskId)) add(e.id);
    for (const c of state.claims ?? []) if (staleTasks.has(c.authorTaskId) || [...c.dependsOn, ...c.evidenceIds].some(id => affected.has(id))) add(c.id);
  }
  state.validityHistory ??= []; state.revalidationQueue ??= []; state.staleTaskIds ??= [];
  for (const record of [...(state.claims ?? []), ...(state.evidence ?? [])]) {
    if (!affected.has(record.id) || record.validityStatus !== "current") continue;
    state.validityHistory.push({ stateVersion: state.stateVersion, reason, record: structuredClone(record) });
    record.validityStatus = withdrawn && rootIds.includes(record.id) ? "withdrawn" : "stale";
    if (record.authorTaskId) {
      const task = state.tasks.find((t: any) => t.id === record.authorTaskId);
      if (task?.taskOutcome === "established") task.taskOutcome = "partial";
      if (!state.revalidationQueue.some((q: any) => q.claimId === record.id && q.status === "pending")) state.revalidationQueue.push({ claimId: record.id, problemId: record.problemId, branchId: record.branchId, inputVersion: record.version + 1, reason, status: "pending" });
    }
  }
  state.acceptedClaimIds = (state.acceptedClaimIds ?? []).filter((id: string) => !affected.has(id));
  for (const id of staleTasks) if (!state.staleTaskIds.includes(id)) state.staleTaskIds.push(id);
  const affectedBranches = new Set((state.claims ?? []).filter((c: any) => affected.has(c.id)).map((c: any) => c.branchId));
  for (const b of state.branches ?? []) if (affectedBranches.has(b.id) && b.validityStatus === "current") b.coverage = "partial";
  if (state.mathematicalOutcome === "established" && affectedBranches.size) state.mathematicalOutcome = "partial";
  return [...affected];
}

export function withdrawClaim(store: RunStore, claimId: string, reason: string) {
  if (!reason.trim()) throw new Error("Withdrawal requires a public reason");
  let affected: string[] = [];
  store.update("claim_withdrawn", { claimId, reason }, state => {
    const claim = state.claims.find((c: any) => c.id === claimId);
    if (!claim || claim.validityStatus !== "current") throw new Error("Missing or non-current withdrawal target");
    affected = invalidateState(state, [claimId], reason, true);
  });
  return { affected };
}
