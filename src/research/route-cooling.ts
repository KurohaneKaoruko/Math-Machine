import type { PublicReference, ResearchRoute } from "../domain/research.js";
import { domainMetadataId } from "../storage/domain-keys.js";
import { ResearchStore, type ResearchTransaction } from "../storage/research-store.js";
import { digest } from "../storage/store.js";
import { routeDependenciesReady, transitionRouteInTransaction } from "./agenda.js";
import { assertResearchValidity } from "./validity.js";

type FailureClass = "stagnation" | "dependency" | "permanent";
interface RouteCooldown { runId: string; routeId: string; failureClass: FailureClass; reason: string; sourceRefs: PublicReference[]; dependencyDigest: string; nextWakeAt: number | null; cooledAtVersion: number }
function dependencyDigest(tx: ResearchTransaction, route: ResearchRoute) {
  return digest(route.dependsOn.map(id => (["claim", "evidence", "task", "route"] as const).map(kind => tx.get(kind, id)).filter(record => record).map(record => ({ kind: record!.kind, id: record!.id, sha256: record!.sha256 }))));
}
function checkedSources(tx: ResearchTransaction, route: ResearchRoute, refs: PublicReference[]) {
  if (refs.length > 32) throw new Error("Research route reopening source capacity exceeded");
  return refs.map(ref => {
    const record = tx.get(ref.kind, ref.id), data = record?.data;
    if (!record || record.revision !== ref.version || record.sha256 !== ref.sha256 || ref.validityGeneration !== tx.head.validityGeneration || data.runId !== tx.head.runId || data.problemId !== route.problemId || data.branchId !== route.branchId) throw new Error("Stale or cross-scope research route cooling source");
    return record;
  });
}
export function coolResearchRoute(store: ResearchStore, routeId: string, expectedRevision: number, failureClass: FailureClass, reason: string, sourceRefs: PublicReference[] = [], now = Date.now()) {
  if (!Number.isSafeInteger(now) || now < 0 || !["stagnation", "dependency", "permanent"].includes(failureClass)) throw new Error("Invalid route cooling policy/time");
  return store.transact("research_route_cooled", { routeId, expectedRevision, failureClass, reason, sourceRefs, now }, tx => {
    assertResearchValidity(tx);
    const saved = tx.get<ResearchRoute>("route", routeId); if (!saved || saved.revision !== expectedRevision || !reason.trim()) throw new Error("Stale research route cooling revision/reason");
    checkedSources(tx, saved.data, sourceRefs);
    const nextWakeAt = failureClass === "permanent" ? null : now + Math.min(900000, 60000 * 2 ** Math.min(4, Math.max(0, saved.data.stagnantRounds - 1)));
    const route = transitionRouteInTransaction(store, tx, routeId, expectedRevision, failureClass === "permanent" ? "blocked" : "cooling", reason, { permanentFailure: failureClass === "permanent", reopenCondition: failureClass === "permanent" ? "须用户明确修复永久配置／权限条件；时间经过不构成修复" : "相关新证据、已修复依赖或一次有界重新探索", nextWakeAt: nextWakeAt === null ? null : new Date(nextWakeAt).toISOString() });
    tx.put("scope_status", domainMetadataId("routeCooldown", routeId), { runId: tx.head.runId, routeId, failureClass, reason, sourceRefs, dependencyDigest: dependencyDigest(tx, route), nextWakeAt, cooledAtVersion: tx.head.stateVersion + 1 } satisfies RouteCooldown);
    return route;
  });
}
export function coolStagnantResearchRoute(store: ResearchStore, routeId: string, sourceRefs: PublicReference[] = [], now = Date.now()) {
  const current = store.get<ResearchRoute>("route", routeId); if (!current) throw new Error("Missing research route");
  const threshold = store.get("configuration", "configuration")?.data.config?.stagnationLimit ?? 2;
  if (!Number.isSafeInteger(threshold) || threshold < 1) throw new Error("Invalid research stagnation threshold");
  if (current.data.stagnantRounds < threshold || !["active", "ready"].includes(current.data.status)) return { cooled: false, route: current.data };
  return { cooled: true, route: coolResearchRoute(store, routeId, current.revision, "stagnation", "连续有界周期未增加有效证据或减少验证缺口；仅冷却本路线", sourceRefs, now).result };
}
export function reopenResearchRoute(store: ResearchStore, routeId: string, expectedRevision: number, basis: { kind: "dependency" | "new_evidence" | "bounded_reexploration"; reason: string; sourceRefs: PublicReference[] }, now = Date.now()) {
  return store.transact("research_route_reopened", { routeId, expectedRevision, basis, now }, tx => {
    assertResearchValidity(tx);
    const saved = tx.get<ResearchRoute>("route", routeId), cooldown = tx.get<RouteCooldown>("scope_status", domainMetadataId("routeCooldown", routeId))?.data;
    if (!saved || saved.revision !== expectedRevision || !cooldown || !["cooling", "blocked"].includes(saved.data.status) || !["dependency", "new_evidence", "bounded_reexploration"].includes(basis.kind) || !basis.reason.trim() || !Number.isSafeInteger(now) || now < 0) throw new Error("Invalid research route reopening basis/version");
    if (cooldown.failureClass === "permanent") throw new Error("Permanent research route failure cannot be retried by time or automatic new epochs");
    const route = saved.data, sources = checkedSources(tx, route, basis.sourceRefs);
    if (!routeDependenciesReady(tx, route)) throw new Error("Research route dependencies remain blocked");
    const changed = dependencyDigest(tx, route) !== cooldown.dependencyDigest;
    const evidence = sources.filter(record => record.kind === "evidence" && record.data.validityStatus === "current" || record.kind === "claim" && record.data.validityStatus === "current" && record.data.kind === "established" && record.data.coverage.complete);
    if (basis.kind === "dependency" && (!changed || !evidence.some(source => route.dependsOn.includes(source.id))) || basis.kind === "new_evidence" && !evidence.some(source => source.sequence > cooldown.cooledAtVersion)) throw new Error("Research route needs changed relevant current inputs, not a repeated reason");
    if (basis.kind === "bounded_reexploration" && (cooldown.nextWakeAt === null || now < cooldown.nextWakeAt)) throw new Error("Research route cooling has not expired");
    const signature = digest({ routeId, kind: basis.kind, inputs: dependencyDigest(tx, route), sources: evidence.map(source => ({ id: source.id, sha256: source.sha256 })).sort((a, b) => a.id.localeCompare(b.id, "en")) });
    const key = `reopening-${signature}`;
    if (tx.get("fingerprint", key)) throw new Error("Research route reopening basis was already used; no unchanged failure replay");
    tx.put("fingerprint", key, { runId: tx.head.runId, category: "route_reopening", routeId, signature }, 0);
    const updated = transitionRouteInTransaction(store, tx, routeId, expectedRevision, "ready", basis.reason, { nextWakeAt: null, reopening: true });
    tx.put("scope_status", domainMetadataId("routeReopening", routeId), { runId: tx.head.runId, problemId: route.problemId, branchId: route.branchId, routeId, reason: basis.reason, kind: basis.kind, sourceRefs: basis.sourceRefs, validityGeneration: tx.head.validityGeneration, reopenedAt: new Date(now).toISOString() });
    return updated;
  });
}
interface AgendaRefresh { runId: string; category: "agenda_refresh"; duplicateRefreshes: number; nextRefreshAt: number; refreshes: number }
export function agendaRefreshState(store: ResearchStore): AgendaRefresh {
  return store.get<AgendaRefresh>("scope_status", "agenda-refresh")?.data ?? { runId: store.head().runId, category: "agenda_refresh", duplicateRefreshes: 0, nextRefreshAt: 0, refreshes: 0 };
}
/** 调用前可读 nextRefreshAt 并可取消等待；提前调用不写入、也不启动 Planner。 */
export function refreshResearchAgenda(store: ResearchStore, onlyRejectedDuplicates: boolean, now = Date.now(), actionKey?: string) {
  if (!Number.isSafeInteger(now) || now < 0) throw new Error("Invalid agenda refresh time");
  const previous = agendaRefreshState(store); if (now < previous.nextRefreshAt) return { allowed: false, ...previous };
  return store.transact("research_agenda_refreshed", { onlyRejectedDuplicates, now }, tx => {
    assertResearchValidity(tx); if (!["created", "running"].includes(tx.head.lifecycle)) throw new Error("Research lifecycle forbids agenda refresh");
    const state = tx.get<AgendaRefresh>("scope_status", "agenda-refresh")?.data ?? previous;
    if (now < state.nextRefreshAt) return { allowed: false, ...state };
    const duplicateRefreshes = onlyRejectedDuplicates ? state.duplicateRefreshes + 1 : 0, refreshes = state.refreshes + 1;
    if (!Number.isSafeInteger(duplicateRefreshes) || !Number.isSafeInteger(refreshes)) throw new Error("Research agenda refresh capacity exhausted");
    const delay = duplicateRefreshes < 3 ? 1000 : Math.min(900000, 60000 * 2 ** Math.min(4, duplicateRefreshes - 3));
    const updated: AgendaRefresh = { ...state, duplicateRefreshes, nextRefreshAt: now + delay, refreshes };
    tx.put("scope_status", "agenda-refresh", updated); return { allowed: true, ...updated };
  }, actionKey ? { actionKey } : {}).result;
}
