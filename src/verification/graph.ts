import { digest } from "../storage/store.js";

/** 数学依赖边与“输出／审查索引”分开；索引反向链接不是证明前提。 */
export function validateProofGraph(state: any) {
  const tasks = new Map<string, any>((state.tasks ?? []).map((t: any) => [t.id, t]));
  const claims = new Map<string, any>((state.claims ?? []).map((c: any) => [c.id, c]));
  const evidence = new Map<string, any>((state.evidence ?? []).map((e: any) => [e.id, e]));
  const attempts = new Map<string, any>((state.attempts ?? []).map((a: any) => [a.id, a]));
  const branches = new Map<string, any>((state.branches ?? []).map((b: any) => [b.id, b]));
  const all = [...tasks.values(), ...claims.values(), ...evidence.values()];
  if (new Set(all.map(r => r.id)).size !== all.length || tasks.size !== (state.tasks ?? []).length || claims.size !== (state.claims ?? []).length || evidence.size !== (state.evidence ?? []).length) throw new Error("Duplicate dependency record ID");
  const scope = (owner: any, target: any) => {
    if (!target || target.runId !== owner.runId || target.runId !== state.runId) throw new Error("Missing or cross-run proof reference");
    if (target.problemId !== owner.problemId || target.branchId !== owner.branchId) throw new Error("Cross-condition/problem proof reference");
  };
  const edges = new Map<string, string[]>();
  for (const task of tasks.values()) {
    for (const id of task.dependsOn) scope(task, tasks.get(id));
    for (const id of task.inputEvidenceIds) scope(task, evidence.get(id));
    edges.set(task.id, [...task.dependsOn, ...task.inputEvidenceIds]);
  }
  for (const e of evidence.values()) {
    const attempt = attempts.get(e.attemptId); scope(e, attempt); scope(e, tasks.get(e.sourceTaskId));
    if (attempt.taskId !== e.sourceTaskId || attempt.executionStatus !== "succeeded" || attempt.origin !== "real_tool" || digest(attempt.parameters) !== digest(e.parameters)) throw new Error("Evidence is not bound to an actual matching successful execution");
    edges.set(e.id, [e.sourceTaskId]);
  }
  for (const claim of claims.values()) {
    scope(claim, tasks.get(claim.authorTaskId));
    const branch = branches.get(claim.branchId);
    if (!branch || digest([...branch.assumptions].sort()) !== digest([...claim.conditions].sort())) throw new Error("Claim conditions differ from branch conditions");
    for (const id of claim.dependsOn) scope(claim, claims.get(id));
    for (const id of claim.evidenceIds) scope(claim, evidence.get(id));
    for (const id of claim.reviewIds) {
      const review = (state.reviews ?? []).find((r: any) => r.id === id); scope(claim, review);
      if (review.claimId !== claim.id || review.claimVersion !== claim.version) throw new Error("Review targets a different claim revision");
    }
    edges.set(claim.id, [...claim.dependsOn, ...claim.evidenceIds, claim.authorTaskId]);
  }
  const visited = new Set<string>(), active = new Set<string>();
  const visit = (id: string) => {
    if (active.has(id)) throw new Error(`Cyclic proof dependency at ${id}`);
    if (visited.has(id)) return;
    active.add(id); for (const next of edges.get(id) ?? []) visit(next); active.delete(id); visited.add(id);
  };
  for (const id of edges.keys()) visit(id);
  return { nodes: edges.size };
}

export function requireTaskScope(state: any, task: any) {
  const stored = state.tasks.find((t: any) => t.id === task.id);
  if (!stored || stored.runId !== state.runId || state.staleTaskIds?.includes(task.id) || ["runId", "branchId", "problemId", "role", "inputDigest", "inputVersion"].some(key => stored[key] !== task[key])) throw new Error("Invalid or stale submitting task identity");
  if (!state.problems.some((p: any) => p.id === task.problemId && p.runId === state.runId)) throw new Error("Missing immutable problem revision");
  return stored;
}
