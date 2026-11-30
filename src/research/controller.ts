import { parseResearchRecord, type ResearchEpoch, type ResearchHead, type ResearchRoute } from "../domain/research.js";
import { ResearchStore } from "../storage/research-store.js";
import { digest } from "../storage/store.js";
import { transitionRouteInTransaction } from "./agenda.js";
import { checkResearchTime, epochActiveTime, transitionResearchClock } from "./clock.js";
import { selectRouteInTransaction } from "./scheduler.js";
import { assertResearchValidity } from "./validity.js";
import { fault } from "../runtime/fault.js";

const activeControllers = new WeakSet<ResearchStore>();
const active = (head: ResearchHead) => ["created", "running"].includes(head.lifecycle);
export class ResearchControllerBusyError extends Error { constructor() { super("Research controller already advancing this writer"); } }
/** 选择与周期身份同一事务提交；已有非结束游标只重入，不重置累计账本或执行旧 finishBranches。 */
export function openResearchEpoch(store: ResearchStore, now = Date.now(), refreshRouteId?: string): ResearchEpoch | null {
  if (!Number.isSafeInteger(now) || now < 0) throw new Error("Invalid research epoch opening time");
  const current = store.readView(view => {
    const head = view.head(); if (!active(head)) return { inactive: true, epoch: null, number: head.epochNumber };
    const epoch = head.currentEpochId ? view.get<ResearchEpoch>("epoch", head.currentEpochId)?.data : null;
    if (head.currentEpochId && (!epoch || epoch.number !== head.epochNumber || epoch.runId !== head.runId)) throw new Error("Research epoch head/cursor integrity mismatch");
    return { inactive: false, epoch: epoch && !["completed", "interrupted"].includes(epoch.phase) ? epoch : null, number: head.epochNumber };
  });
  if (current.inactive) return null; if (current.epoch) return current.epoch;
  store.assertDispatchCapacity();
  const number = current.number + 1; if (!Number.isSafeInteger(number)) throw new Error("Research epoch identity capacity exhausted");
  const opened = store.transact("research_epoch_opened", { number, refreshRouteId: refreshRouteId ?? null }, tx => {
    assertResearchValidity(tx); checkResearchTime(tx, null, now);
    if (!active(tx.head) || tx.head.epochNumber !== number - 1) throw new Error("Stale research epoch opening cursor/lifecycle");
    const choice = refreshRouteId ? null : selectRouteInTransaction(store, tx); if (!refreshRouteId && !choice?.selection) return null;
    const route = tx.get<ResearchRoute>("route", refreshRouteId ?? choice!.selection!.routeId)!.data;
    if (refreshRouteId && !["cooling", "blocked", "exhausted"].includes(route.status)) throw new Error("Agenda refresh must not replay a ready or active route");
    const epoch = parseResearchRecord("ResearchEpoch", { schemaVersion: 1, id: `epoch-${digest({ runId: tx.head.runId, number })}`, runId: tx.head.runId, problemId: route.problemId, branchId: route.branchId, routeId: route.id, number, phase: "created", planId: null, openedAt: new Date(now).toISOString(), closedAt: null, planningRounds: 0, modelRequests: 0, toolExecutions: 0, activeMs: 0 });
    tx.put("epoch", epoch.id, epoch, 0); tx.head.epochNumber = number; tx.head.currentEpochId = epoch.id; tx.head.lifecycle = "running";
    if (refreshRouteId) tx.put("scope_status", `refresh-${epoch.id}`, { runId: tx.head.runId, epochId: epoch.id, routeId: route.id, category: "agenda_refresh_only" }, 0);
    transitionResearchClock(tx, true, epoch.id, now);
    return epoch;
  }).result;
  if (opened) fault("research_epoch_opened"); return opened;
}
export function beginResearchEpoch(store: ResearchStore, epochId: string) {
  const current = store.get<ResearchEpoch>("epoch", epochId); if (!current) throw new Error("Missing research epoch");
  if (current.data.phase !== "created") return current.data;
  return store.transact("research_epoch_execution_started", { epochId }, tx => {
    assertResearchValidity(tx); const current = tx.get<ResearchEpoch>("epoch", epochId)!;
    if (!active(tx.head) || tx.head.currentEpochId !== epochId || current.data.phase !== "created") throw new Error("Invalid research epoch execution cursor/lifecycle");
    return tx.put("epoch", epochId, { ...current.data, phase: "planning" }, current.revision).data as ResearchEpoch;
  }, { actionKey: `epoch-begin:${epochId}` }).result;
}
export function checkpointResearchEpoch(store: ResearchStore, epochId: string) {
  return store.transact("research_epoch_checkpoint", { epochId }, tx => {
    const current = tx.get<ResearchEpoch>("epoch", epochId);
    if (!current || !active(tx.head) || tx.head.currentEpochId !== epochId || ["completed", "interrupted"].includes(current.data.phase)) throw new Error("Invalid research epoch checkpoint cursor/lifecycle");
    return tx.put("epoch", epochId, { ...current.data, phase: "checkpoint" }, current.revision).data as ResearchEpoch;
  }, { actionKey: `epoch-checkpoint:${epochId}` }).result;
}
export function closeResearchEpoch(store: ResearchStore, epochId: string, now = Date.now()) {
  if (!Number.isSafeInteger(now) || now < 0) throw new Error("Invalid research epoch closing time");
  const closed = store.transact("research_epoch_closed", { epochId }, tx => {
    assertResearchValidity(tx); const current = tx.get<ResearchEpoch>("epoch", epochId);
    if (!current || !active(tx.head) || tx.head.currentEpochId !== epochId || current.data.phase !== "checkpoint") throw new Error("Invalid research epoch closing cursor/lifecycle");
    const usage = tx.usage("epoch", epochId), activeMs = epochActiveTime(tx, epochId, now);
    transitionResearchClock(tx, false, epochId, now);
    const epoch = parseResearchRecord("ResearchEpoch", { ...current.data, phase: "completed", closedAt: new Date(now).toISOString(), planningRounds: usage.planningRounds, modelRequests: usage.modelRequests, toolExecutions: usage.toolExecutions, activeMs });
    tx.put("epoch", epochId, epoch, current.revision);
    const route = tx.get<ResearchRoute>("route", epoch.routeId); if (!route) throw new Error("Missing research epoch route");
    if (route.data.status === "active") transitionRouteInTransaction(store, tx, route.id, route.revision, "ready", "有界研究周期已关闭；原目标是否完成由独立全局门禁决定");
    return epoch;
  }, { actionKey: `epoch-close:${epochId}` }).result;
  fault("research_epoch_closed"); return closed;
}
export interface ResearchControllerOptions {
  executeEpoch: (epoch: ResearchEpoch) => Promise<void>;
  afterEpoch?: (epoch: ResearchEpoch) => void | Promise<void>;
  signal?: AbortSignal;
  now?: () => number;
  resolveIdle?: () => Promise<ResearchEpoch | null>;
}
export async function advanceResearchController(store: ResearchStore, options: ResearchControllerOptions) {
  if (activeControllers.has(store)) throw new ResearchControllerBusyError();
  activeControllers.add(store);
  try {
    options.signal?.throwIfAborted();
    const epoch = openResearchEpoch(store, options.now?.() ?? Date.now()) ?? await options.resolveIdle?.(); if (!epoch) return null;
    const current = beginResearchEpoch(store, epoch.id);
    if (current.phase !== "checkpoint") { await options.executeEpoch(current); options.signal?.throwIfAborted(); checkpointResearchEpoch(store, epoch.id); }
    options.signal?.throwIfAborted(); const closed = closeResearchEpoch(store, epoch.id, options.now?.() ?? Date.now());
    await options.afterEpoch?.(closed); return closed;
  } finally { activeControllers.delete(store); }
}
/** 不提供生命周期轮次上限；暂时没有就绪工作交给探索／阻塞分类层，而非伪造完成。 */
export async function runResearchController(store: ResearchStore, options: ResearchControllerOptions) {
  for (;;) {
    options.signal?.throwIfAborted();
    if (!active(store.head())) return { reason: "inactive" as const, head: store.head() };
    const epoch = await advanceResearchController(store, options);
    if (!epoch) return { reason: "no_ready_route" as const, head: store.head() };
  }
}
