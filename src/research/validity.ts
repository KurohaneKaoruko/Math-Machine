import type { ResearchStore, ResearchTransaction, RecordKind } from "../storage/research-store.js";
import { domainMetadataId } from "../storage/domain-keys.js";
import { digest } from "../storage/store.js";
import { fault } from "../runtime/fault.js";

type ValidityView = Pick<ResearchTransaction, "head" | "get">;
type InvalidationKind = "claim" | "evidence" | "task" | "note";
interface ValidityState { runId: string; generation: number; pendingJobs: number }
interface InvalidationJob {
  runId: string; generation: number; rootKind: InvalidationKind; rootId: string; reason: string;
  status: "invalidation_job_pending" | "invalidation_job_done"; pendingItems: number; processedItems: number;
}
interface InvalidationItem { runId: string; jobId: string; nodeKind: InvalidationKind; nodeId: string; prepared: boolean; cursor: string; status: string }
const stateId = "validity-state";
export class ResearchValidityError extends Error {
  readonly reason = "stale_validity_generation";
  constructor() { super("Stale research validity generation or pending dependency invalidation; no new dispatch or acceptance is allowed"); }
}
export function researchValidity(view: ValidityView): ValidityState {
  const state = view.get<ValidityState>("scope_status", stateId)?.data ?? { runId: view.head.runId, generation: 0, pendingJobs: 0 };
  if (state.runId !== view.head.runId || state.generation !== view.head.validityGeneration || !Number.isSafeInteger(state.pendingJobs) || state.pendingJobs < 0) throw new Error("Research validity barrier integrity mismatch");
  return state;
}
export function assertResearchValidity(view: ValidityView, generation = view.head.validityGeneration) {
  if (researchValidity(view).pendingJobs || generation !== view.head.validityGeneration) throw new ResearchValidityError();
}
export function researchRecordCurrent(view: ValidityView, kind: InvalidationKind, id: string) {
  if (researchValidity(view).pendingJobs) return false;
  const record = view.get(kind, id)?.data;
  return !!record && (["task", "note"].includes(kind) ? view.get("scope_status", domainMetadataId(kind === "task" ? "staleTask" : "staleNote", id))?.data.value !== true : record.validityStatus === "current");
}
const itemId = (jobId: string, kind: RecordKind, id: string) => `invitem-${digest({ jobId, kind, id })}`;
function addItem(tx: ResearchTransaction, jobId: string, kind: InvalidationKind, id: string) {
  const key = itemId(jobId, kind, id); if (tx.get("scope_status", key)) return false;
  tx.put("scope_status", key, { runId: tx.head.runId, jobId, nodeKind: kind, nodeId: id, prepared: false, cursor: "", status: `invalidation_item:${jobId}` } satisfies InvalidationItem, 0);
  return true;
}
/** 调用者已在同一事务中标记根记录时，markRoot=false 避免二次写相同记录。 */
export function queueResearchInvalidation(tx: ResearchTransaction, kind: InvalidationKind, id: string, reason: string, options: { markRoot?: boolean; withdrawn?: boolean } = {}) {
  const root = tx.get(kind, id); if (!root || !reason.trim()) throw new Error("Invalid research invalidation root/reason");
  const state = researchValidity(tx), generation = state.generation + 1;
  if (!Number.isSafeInteger(generation) || !Number.isSafeInteger(state.pendingJobs + 1)) throw new Error("Research validity generation capacity exhausted");
  if (options.markRoot !== false) {
    if (["task", "note"].includes(kind)) { const key = domainMetadataId(kind === "task" ? "staleTask" : "staleNote", id); tx.put("scope_status", key, { runId: tx.head.runId, nodeId: id, value: true, generation }); }
    else tx.put(kind, id, { ...root.data, validityStatus: options.withdrawn ? "withdrawn" : "stale" }, root.revision);
  }
  const jobId = `invalidation-${digest({ generation, kind, id })}`;
  tx.put("scope_status", jobId, { runId: tx.head.runId, generation, rootKind: kind, rootId: id, reason, status: "invalidation_job_pending", pendingItems: 1, processedItems: 0 } satisfies InvalidationJob, 0);
  addItem(tx, jobId, kind, id);
  tx.head.validityGeneration = generation;
  tx.put("scope_status", stateId, { ...state, generation, pendingJobs: state.pendingJobs + 1 });
  if (tx.head.mathematicalOutcome === "established") tx.head.mathematicalOutcome = "partial";
  return { generation, jobId };
}
export function invalidateResearchRecord(store: ResearchStore, kind: InvalidationKind, id: string, reason: string, options: { withdrawn?: boolean; actionKey?: string } = {}) {
  const result = store.transact("validity_generation_advanced", { kind, id, reason, withdrawn: options.withdrawn ?? false }, tx => {
    const root = tx.get(kind, id); if (!root) throw new Error("Missing research invalidation root");
    if (!["task", "note"].includes(kind) && ["stale", "withdrawn"].includes(root.data.validityStatus) && (!options.withdrawn || root.data.validityStatus === "withdrawn")) return { generation: tx.head.validityGeneration, jobId: null };
    return queueResearchInvalidation(tx, kind, id, reason, options);
  }, options.actionKey ? { actionKey: options.actionKey } : {});
  fault("validity_generation_committed"); return result;
}
function checkedIndexRecord<T>(tx: ResearchTransaction, id: string | undefined, status: string) {
  const record = id ? tx.get<T & { status: string }>("scope_status", id) : null;
  if (!record || record.data.status !== status) throw new Error("Research invalidation queue index integrity mismatch");
  return record;
}
/** 每事务只扩展一个节点的一页反向关系；扇出和闭包总量均不进入 head 或单记录数组。 */
export function processResearchInvalidation(store: ResearchStore, maxEdges = 32) {
  if (!Number.isSafeInteger(maxEdges) || maxEdges < 1 || maxEdges > 32) throw new Error("Invalid research invalidation page size");
  return store.transact("dependency_invalidation_batch", { maxEdges }, tx => {
    const state = researchValidity(tx); if (!state.pendingJobs) return { pendingJobs: 0, processedEdges: 0, processedNode: null };
    const row = store.db.prepare("SELECT id FROM records INDEXED BY records_status WHERE kind='scope_status' AND status='invalidation_job_pending' ORDER BY sequence,id LIMIT 1").get() as { id: string } | undefined;
    const jobRecord = checkedIndexRecord<InvalidationJob>(tx, row?.id, "invalidation_job_pending"), job = jobRecord.data;
    const itemStatus = `invalidation_item:${jobRecord.id}`;
    const itemRow = store.db.prepare("SELECT id FROM records INDEXED BY records_status WHERE kind='scope_status' AND status=? ORDER BY sequence,id LIMIT 1").get(itemStatus) as { id: string } | undefined;
    const itemRecord = checkedIndexRecord<InvalidationItem>(tx, itemRow?.id, itemStatus), item = itemRecord.data;
    if (item.jobId !== jobRecord.id || item.runId !== tx.head.runId || !["claim", "evidence", "task", "note"].includes(item.nodeKind)) throw new Error("Research invalidation queue scope mismatch");
    const record = tx.get(item.nodeKind, item.nodeId); if (!record) throw new Error("Missing research invalidation dependency");
    if (!item.prepared) {
      if (["task", "note"].includes(item.nodeKind)) {
        const key = domainMetadataId(item.nodeKind === "task" ? "staleTask" : "staleNote", item.nodeId), previous = tx.get("scope_status", key);
        tx.put("scope_status", key, { runId: tx.head.runId, taskId: item.nodeId, value: true, generation: job.generation }, previous?.revision ?? 0);
        if (record.data.taskOutcome === "established") tx.put("task", record.id, { ...record.data, taskOutcome: "partial" }, record.revision);
      } else if (record.data.validityStatus === "current") tx.put(item.nodeKind, record.id, { ...record.data, validityStatus: "stale" }, record.revision);
      tx.put("scope_status", domainMetadataId("invalidation", `${item.nodeKind}:${item.nodeId}`), { runId: tx.head.runId, category: "validity_history", nodeKind: item.nodeKind, nodeId: item.nodeId, previousHash: record.sha256, reason: job.reason, generation: job.generation });
      if (item.nodeKind === "claim") {
        tx.put("scope_status", domainMetadataId("revalidation", record.id), { runId: tx.head.runId, claimId: record.id, problemId: record.data.problemId, branchId: record.data.branchId, inputVersion: record.data.version + 1, reason: job.reason, status: "pending" });
        const author = tx.get("task", record.data.authorTaskId);
        if (author?.data.taskOutcome === "established") tx.put("task", author.id, { ...author.data, taskOutcome: "partial" }, author.revision);
      }
      if (record.data.branchId) {
        const branch = tx.get("branch", record.data.branchId);
        if (branch?.data.validityStatus === "current" && branch.data.coverage !== "partial") tx.put("branch", branch.id, { ...branch.data, coverage: "partial" }, branch.revision);
      }
    }
    const edges = store.db.prepare("SELECT id FROM relations WHERE to_kind=? AND to_id=? AND relation='depends_on' AND id>? ORDER BY id LIMIT ?").all(item.nodeKind, item.nodeId, item.cursor, maxEdges + 1) as unknown as { id: string }[];
    let pendingItems = job.pendingItems;
    for (const edge of edges.slice(0, maxEdges)) {
      const relation = tx.get("relation", edge.id)?.data;
       if (!relation || relation.toKind !== item.nodeKind || relation.toId !== item.nodeId || relation.relation !== "depends_on" || !["claim", "evidence", "task", "note"].includes(relation.fromKind)) throw new Error("Invalid research invalidation relation");
      if (addItem(tx, jobRecord.id, relation.fromKind, relation.fromId)) pendingItems++;
    }
    const done = edges.length <= maxEdges;
    if (done) pendingItems--;
    if (!Number.isSafeInteger(pendingItems) || pendingItems < 0 || !Number.isSafeInteger(job.processedItems + (done ? 1 : 0))) throw new Error("Research invalidation queue capacity exhausted");
    tx.put("scope_status", itemRecord.id, { ...item, prepared: true, cursor: edges[Math.min(edges.length, maxEdges) - 1]?.id ?? item.cursor, status: done ? "invalidation_item_done" : itemStatus }, itemRecord.revision);
    tx.put("scope_status", jobRecord.id, { ...job, pendingItems, processedItems: job.processedItems + (done ? 1 : 0), status: pendingItems ? "invalidation_job_pending" : "invalidation_job_done" }, jobRecord.revision);
    if (!pendingItems) tx.put("scope_status", stateId, { ...state, pendingJobs: state.pendingJobs - 1 });
    return { pendingJobs: state.pendingJobs - (pendingItems ? 0 : 1), processedEdges: Math.min(edges.length, maxEdges), processedNode: item.nodeId };
  }).result;
}
