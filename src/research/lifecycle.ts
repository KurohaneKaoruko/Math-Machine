import { parseResearchRecord, type ResearchBlocker, type ResearchHead } from "../domain/research.js";
import { ResearchStore } from "../storage/research-store.js";
import { digest } from "../storage/store.js";
import { transitionResearchClock } from "./clock.js";

export function assertResearchLifecycle(head: ResearchHead) {
  const terminal = ["completed", "cancelled", "failed"].includes(head.lifecycle), waiting = ["awaiting_input", "awaiting_resource", "awaiting_capability", "waiting_retry", "pausing", "paused", "cancelling"].includes(head.lifecycle);
  if (terminal !== (head.terminationReason !== null) || waiting !== (head.suspensionReason !== null) || (head.lifecycle === "waiting_retry") !== (head.nextWakeAt !== null)) throw new Error("Research lifecycle/reason fields are inconsistent");
  if ((head.lifecycle === "completed") !== ["established", "refuted"].includes(head.mathematicalOutcome)) throw new Error("Only independently completed research has a final mathematical outcome");
  if ((terminal || waiting) && head.clock.runningSince !== null) throw new Error("Inactive research cannot accrue active time");
}
export function suspendResearch(store: ResearchStore, blocker: Omit<ResearchBlocker, "id" | "runId" | "schemaVersion" | "createdAt">, now = Date.now(), emergency = false) {
  if (blocker.kind === "integrity") throw new Error("Integrity failure must not be disguised as a resumable input wait");
  const head = store.head(); if (!["created", "running", "waiting_retry"].includes(head.lifecycle)) return;
  const record = parseResearchRecord("ResearchBlocker", { ...blocker, schemaVersion: 1, runId: head.runId, id: `blocker-${digest({ stateVersion: head.stateVersion, blocker })}`, createdAt: new Date(now).toISOString() });
  store.transact("research_suspended", { blockerId: record.id, reason: record.reason }, tx => {
    if (!["created", "running", "waiting_retry"].includes(tx.head.lifecycle)) throw new Error("Research suspension lost lifecycle ordering");
    transitionResearchClock(tx, false, tx.head.currentEpochId, now); tx.put("blocker", record.id, record, 0);
    tx.put("scope_status", "suspension-authorization", { runId: tx.head.runId, authorizationVersion: tx.head.authorizationVersion, blockerId: record.id });
    tx.head.lifecycle = blocker.kind === "resource" ? "awaiting_resource" : blocker.kind === "capability" ? "awaiting_capability" : "awaiting_input";
    tx.head.suspensionReason = blocker.reason; tx.head.terminationReason = null; tx.head.nextWakeAt = null; assertResearchLifecycle(tx.head);
  }, { emergencyCheckpoint: emergency });
}
export function failResearch(store: ResearchStore, error: unknown, now = Date.now()) {
  const head = store.head(); if (["completed", "cancelled", "failed"].includes(head.lifecycle)) return;
  const blocker = parseResearchRecord("ResearchBlocker", { schemaVersion: 1, id: `blocker-${digest({ stateVersion: head.stateVersion, reason: "unsafe_continuation" })}`, runId: head.runId, kind: "integrity", reason: "unsafe_continuation", requiredAction: `研究执行不能安全继续：${String(error)}；请显式核对最后可靠提交 ${head.stateVersion}/${head.lastCommitHash}，不要通过新周期跳过错误`, affectedIds: [], sourceRefs: [], createdAt: new Date(now).toISOString() });
  store.transact("research_execution_failed", { blockerId: blocker.id, lastReliableStateVersion: head.stateVersion, error: String(error) }, tx => {
    transitionResearchClock(tx, false, tx.head.currentEpochId, now); tx.put("blocker", blocker.id, blocker, 0); tx.head.lifecycle = "failed"; tx.head.terminationReason = "unsafe_continuation"; tx.head.suspensionReason = null; tx.head.nextWakeAt = null; assertResearchLifecycle(tx.head);
  }, { emergencyCheckpoint: true });
}
/** 只持久化控制次序；活动清理由引擎完成，重复控制或终态不会重开运行。 */
export function requestResearchControl(store: ResearchStore, action: "pause" | "cancel", now = Date.now()) {
  if (!["pause", "cancel"].includes(action)) throw new Error("Invalid research control action");
  const head = store.head();
  if (["completed", "cancelled", "failed", "cancelling"].includes(head.lifecycle) || action === "pause" && ["paused", "pausing"].includes(head.lifecycle)) return head;
  return store.transact("research_control_requested", { action }, tx => {
    transitionResearchClock(tx, false, tx.head.currentEpochId, now); tx.head.controlVersion++;
    tx.head.lifecycle = action === "pause" ? "pausing" : "cancelling"; tx.head.suspensionReason = `user_${action}_requested`; tx.head.terminationReason = null; tx.head.nextWakeAt = null; assertResearchLifecycle(tx.head); return tx.head;
  }, { emergencyCheckpoint: true }).head;
}
export function finishResearchControl(store: ResearchStore, now = Date.now()) {
  const head = store.head(); if (!["pausing", "cancelling"].includes(head.lifecycle)) return head;
  return store.transact("research_control_finished", { controlVersion: head.controlVersion }, tx => {
    if (tx.head.controlVersion !== head.controlVersion || tx.head.lifecycle !== head.lifecycle) throw new Error("Research control commit order changed");
    transitionResearchClock(tx, false, tx.head.currentEpochId, now);
    tx.head.lifecycle = head.lifecycle === "pausing" ? "paused" : "cancelled"; tx.head.suspensionReason = tx.head.lifecycle === "paused" ? "user_paused" : null;
    tx.head.terminationReason = tx.head.lifecycle === "cancelled" ? "user_cancelled" : null; tx.head.nextWakeAt = null; assertResearchLifecycle(tx.head);
  }, { emergencyCheckpoint: true }).head;
}
