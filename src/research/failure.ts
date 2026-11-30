import { ResearchStore } from "../storage/research-store.js";
import { DomainCapacityError } from "../storage/domain-repository.js";
import { ResearchPersistenceError, ResearchStorageCapacityError } from "../storage/research-capacity.js";
import { ResearchBudgetError } from "./budget.js";
import { ResearchTimeLimitError } from "./clock.js";
import { ResearchContextCapacityError } from "./context.js";
import { failResearch, finishResearchControl, requestResearchControl, suspendResearch } from "./lifecycle.js";
import { ResearchProviderPermanentError } from "./provider-health.js";

/** 失败不改数学可信等级；持久化失败本身不能再被声称已保存成安全等待。 */
export function recordResearchFailure(store: ResearchStore, error: unknown, signal?: AbortSignal, now = Date.now()) {
  if (error instanceof ResearchPersistenceError) throw error;
  const head = store.head();
  if (["pausing", "cancelling"].includes(head.lifecycle)) return finishResearchControl(store, now);
  if (["completed", "cancelled", "failed", "paused", "awaiting_input", "awaiting_resource", "awaiting_capability"].includes(head.lifecycle)) return head;
  if (signal?.aborted) { requestResearchControl(store, /run_pause_requested/.test(String(signal.reason)) ? "pause" : "cancel", now); return finishResearchControl(store, now); }
  if (error instanceof ResearchProviderPermanentError) { suspendResearch(store, { kind: "configuration", reason: `provider_${error.category}`, requiredAction: `${error.message}；请修正同一 Provider/model 的凭据或配置后显式恢复；禁止自动换来源或回退 Mock`, affectedIds: head.currentEpochId ? [head.currentEpochId] : [], sourceRefs: [] }, now); return store.head(); }
  let reason: string | null = null, action = "请显式补充累计资源授权，再恢复同一运行；既有消耗和未知预留不会清零";
  if (error instanceof ResearchBudgetError) reason = `${error.level}_${error.metric}_exhausted`;
  else if (error instanceof ResearchTimeLimitError) reason = error.reason;
  else if (error instanceof ResearchContextCapacityError || error instanceof DomainCapacityError) { reason = "context_capacity"; action = "必要公开语义超过容量；请显式补充上下文容量，不截断原问题或删除必要依赖"; }
  else if (error instanceof ResearchStorageCapacityError) { reason = "storage_capacity"; action = "当前存储余量不足；请释放外部空间或显式补充容量，再恢复原运行；不得删除数学证据和审计历史"; }
  if (reason) suspendResearch(store, { kind: "resource", reason, requiredAction: action, affectedIds: head.currentEpochId ? [head.currentEpochId] : [], sourceRefs: [] }, now, error instanceof ResearchStorageCapacityError);
  else failResearch(store, error, now);
  return store.head();
}
