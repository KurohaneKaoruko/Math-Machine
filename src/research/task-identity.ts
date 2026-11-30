import type { Role, Task } from "../domain/schemas.js";
import { digest } from "../storage/store.js";
import { domainMetadataId } from "../storage/domain-repository.js";
import type { ResearchTransaction } from "../storage/research-store.js";
import { makeScopedTask } from "../workflow/tasks.js";
import { assertResearchValidity } from "./validity.js";

export interface ResearchTaskIdentity { epochId: string; routeId: string; planRevision: string; nodeKey: string }
export function makeResearchTask(runId: string, problem: any, role: Role, branch: any, identity: ResearchTaskIdentity, dependsOn: string[] = [], allowedTools?: string[]) {
  return makeScopedTask(runId, problem, role, branch, `node-${digest(identity)}`, identity.planRevision, dependsOn, allowedTools ?? ["math_calculate", "research_read"]);
}
export function bindResearchTask(tx: ResearchTransaction, task: Task, identity: ResearchTaskIdentity) {
  const epoch = tx.get("epoch", identity.epochId)?.data, route = tx.get("route", identity.routeId)?.data;
  if (task.runId !== tx.head.runId || epoch?.runId !== task.runId || epoch.branchId !== task.branchId || route?.runId !== task.runId || route.branchId !== task.branchId || task.planId !== identity.planRevision) throw new Error("Research task identity scope mismatch");
  const id = domainMetadataId("researchTask", task.id), previous = tx.get("scope_status", id);
  const binding = { runId: task.runId, problemId: task.problemId, branchId: task.branchId, taskId: task.id, ...identity };
  if (previous && digest(previous.data) !== digest(binding)) throw new Error("Immutable research task identity conflict");
  if (!previous) { tx.put("scope_status", id, binding, 0); tx.link("epoch", identity.epochId, "owns_task", "task", task.id); }
}
export function requireResearchTask(view: Pick<ResearchTransaction, "head" | "get">, task: Task, generation?: number) {
  assertResearchValidity(view, generation);
  const current = view.get<Task>("task", task.id), binding = view.get<ResearchTaskIdentity>("scope_status", domainMetadataId("researchTask", task.id))?.data;
  const problem = view.get("problem", task.problemId)?.data, branch = view.get("branch", task.branchId)?.data;
  const stale = view.get("scope_status", domainMetadataId("staleTask", task.id))?.data.value === true;
  const epoch = binding && view.get("epoch", binding.epochId)?.data;
  if (!current || !binding || !["created", "running"].includes(view.head.lifecycle) || stale || ["runId", "problemId", "branchId", "role", "inputVersion", "inputDigest", "planId"].some(key => (current.data as any)[key] !== (task as any)[key]) || task.runId !== view.head.runId || problem?.runId !== task.runId || problem.version !== task.inputVersion || branch?.problemId !== task.problemId || branch.runId !== task.runId || branch.validityStatus !== "current" || epoch?.runId !== task.runId || epoch.branchId !== task.branchId || ["completed", "interrupted"].includes(epoch.phase) || view.head.currentEpochId !== binding.epochId) throw new Error("Stale or mismatched research task identity/scope");
  for (const id of current.data.inputEvidenceIds) {
    const evidence = view.get("evidence", id)?.data;
    if (!evidence || evidence.validityStatus !== "current" || evidence.runId !== task.runId || evidence.problemId !== task.problemId || evidence.branchId !== task.branchId) throw new Error("Stale research task input evidence");
  }
  return { task: current, binding, problem, branch };
}
