import type { Task } from "../domain/schemas.js";
import { parseRecord } from "../domain/schemas.js";
import { parseResearchRecord } from "../domain/research.js";
import { ResearchStore } from "../storage/research-store.js";
import { domainMetadataId } from "../storage/domain-keys.js";
import { digest } from "../storage/store.js";
import { ResearchContextCapacityError } from "./context.js";
import { requireResearchTask, makeResearchTask, bindResearchTask } from "./task-identity.js";
import { readAuthorization } from "./authorization.js";
import { publicReference } from "./references.js";

export function effectiveResearchTask(store: ResearchStore, task: Task): Task {
  const metadata = store.get("scope_status", domainMetadataId("contextContinuation", task.id))?.data;
  const root = metadata?.rootTaskId ?? task.id, head = store.get("scope_status", domainMetadataId("taskContinuationHead", root))?.data;
  const current = store.get<Task>("task", head?.taskId ?? task.id)?.data;
  if (!current || current.runId !== task.runId || current.problemId !== task.problemId || current.branchId !== task.branchId || current.role !== task.role) throw new Error("Invalid research continuation head/scope");
  return current;
}

/** 会话容量结束后只保留已提交的公开产物；新身份不继承失败会话的 transcript。 */
export function createResearchContinuation(store: ResearchStore, task: Task, error: ResearchContextCapacityError | { reason: "provider_retry" }) {
  if (error instanceof ResearchContextCapacityError && error.minimal) throw error;
  const category = error instanceof ResearchContextCapacityError ? "capacity" : "provider_retry";
  return store.transact(`research_role_${category}_continuation`, { taskId: task.id, ...(error instanceof ResearchContextCapacityError ? { bytes: error.bytes, limit: error.limit } : {}) }, tx => {
    const context = requireResearchTask(tx, task), max = readAuthorization(tx).policy.context.maxRecords;
    const prior = tx.get("scope_status", domainMetadataId("contextContinuation", task.id))?.data, rootTaskId = prior?.rootTaskId ?? task.id, ordinal = (prior?.ordinal ?? 0) + 1;
    if (!Number.isSafeInteger(ordinal)) throw new Error("Research role continuation identity capacity exhausted");
    const produced = store.db.prepare("SELECT id FROM relations WHERE from_kind='task' AND from_id=? AND relation='produced_evidence' ORDER BY id LIMIT ?").all(task.id, Math.min(max, 128) + 1) as unknown as { id: string }[];
    if (produced.length > Math.min(max, 128)) throw new ResearchContextCapacityError("Committed public evidence exceeds continuation capacity", true, produced.length, Math.min(max, 128));
    const evidence = produced.map(row => { const relation = tx.get("relation", row.id)!.data; if (relation.fromId !== task.id || relation.relation !== "produced_evidence" || relation.toKind !== "evidence") throw new Error("Invalid continuation evidence index"); return relation.toId as string; });
    const claimIds = [...new Set([...(prior?.claimIds ?? []), ...context.task.data.outputIds.filter((id: string) => tx.get("claim", id))])];
    const evidenceIds = [...new Set([...context.task.data.inputEvidenceIds, ...evidence])];
    if (claimIds.length + evidenceIds.length > max || evidenceIds.length > 128) throw new ResearchContextCapacityError("Necessary committed continuation semantics exceed capacity", true, claimIds.length + evidenceIds.length, max);
    const identity = { epochId: context.binding.epochId, routeId: context.binding.routeId, planRevision: context.binding.planRevision, nodeKey: `${category}-${digest({ rootTaskId, ordinal })}` };
    const next = makeResearchTask(task.runId, context.problem, task.role, context.branch, identity, context.task.data.dependsOn, context.task.data.allowedTools);
    const nextTask = parseRecord("Task", { ...next, goal: context.task.data.goal, expectedOutput: context.task.data.expectedOutput, inputEvidenceIds: evidenceIds, inputDigest: digest({ input: next.inputDigest, predecessorTaskId: task.id, claimIds, evidenceIds }) });
    tx.put("task", nextTask.id, nextTask, 0); bindResearchTask(tx, nextTask, identity);
    const target = tx.get("scope_status", domainMetadataId("taskTargets", task.id))?.data.value;
    if (target) tx.put("scope_status", domainMetadataId("taskTargets", nextTask.id), { runId: task.runId, name: "taskTargets", key: nextTask.id, value: target }, 0);
    tx.put("scope_status", domainMetadataId("contextContinuation", nextTask.id), { runId: task.runId, problemId: task.problemId, branchId: task.branchId, taskId: nextTask.id, rootTaskId, predecessorTaskId: task.id, ordinal, claimIds, evidenceIds }, 0);
    tx.put("scope_status", domainMetadataId("taskContinuationHead", rootTaskId), { runId: task.runId, rootTaskId, taskId: nextTask.id, ordinal });
    for (const id of evidenceIds) tx.link("task", nextTask.id, "depends_on", "evidence", id);
    for (const id of claimIds) tx.link("task", nextTask.id, "depends_on", "claim", id);
    return nextTask;
  }, { actionKey: `${category}-continuation:${task.id}` }).result;
}
export function recordResearchContextBlocker(store: ResearchStore, task: Task, error: ResearchContextCapacityError) {
  return store.transact("research_context_capacity_blocked", { taskId: task.id, bytes: error.bytes, limit: error.limit }, tx => {
    const blocker = parseResearchRecord("ResearchBlocker", { schemaVersion: 1, id: `blocker-${digest({ taskId: task.id, reason: "context_capacity" })}`, runId: tx.head.runId, kind: "resource", reason: "context_capacity", requiredAction: "必要公开语义或完整初始请求超过允许容量；请显式补充足够上下文容量或修正模型／任务配置，不删除原条件", affectedIds: [task.id], sourceRefs: [publicReference(tx, "task", task.id)], createdAt: new Date().toISOString() });
    tx.put("blocker", blocker.id, blocker); return blocker;
  });
}
