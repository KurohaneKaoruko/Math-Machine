import type { AgendaItem, ResearchRoute } from "../domain/research.js";
import { ResearchStore, type ResearchTransaction } from "../storage/research-store.js";
import { readAuthorization } from "./authorization.js";
import { routeDependenciesReady, transitionRouteInTransaction, ResearchRouteError } from "./agenda.js";
import { assertResearchValidity } from "./validity.js";
import { obligationCovered } from "./progress.js";
import { SEMANTIC_COVERAGE_ID, type SemanticCoverage } from "./semantics.js";

/** 两个固定大小的索引窗口；每五次选择的最老配额不受优先级覆盖。 */
export function selectResearchRoute(store: ResearchStore, actionKey?: string) {
  return store.transact("research_route_selection", { fairnessWindow: 5, candidateWindow: 16 }, tx => selectRouteInTransaction(store, tx), actionKey ? { actionKey } : {});
}
export function selectRouteInTransaction(store: ResearchStore, tx: ResearchTransaction) {
    assertResearchValidity(tx);
    if (!["created", "running"].includes(tx.head.lifecycle)) throw new ResearchRouteError("route_scope", "Research lifecycle forbids route selection");
    const active = tx.get("scope_status", "agenda-counters")?.data.activeRoutes ?? 0;
    if (active >= readAuthorization(tx).policy.maxActiveRoutes) throw new ResearchRouteError("route_capacity", "Active research route capacity is occupied");
    const ordinal = tx.head.selectionOrdinal + 1;
    if (!Number.isSafeInteger(ordinal)) throw new ResearchRouteError("route_capacity", "Research selection ordinal capacity exhausted");
    const oldest = store.db.prepare("SELECT id FROM records INDEXED BY agenda_oldest WHERE kind='agenda' AND status='ready' ORDER BY json_extract(data,'$.lastSelectedOrdinal'),json_extract(data,'$.createdOrdinal'),id LIMIT 16").all() as unknown as { id: string }[];
    const priority = store.db.prepare("SELECT id FROM records INDEXED BY agenda_priority WHERE kind='agenda' AND status='ready' ORDER BY json_extract(data,'$.priority') DESC,json_extract(data,'$.lastSelectedOrdinal'),json_extract(data,'$.createdOrdinal'),id LIMIT 16").all() as unknown as { id: string }[];
    const evaluated: { agenda: AgendaItem; route: ResearchRoute; revision: number; priority: number; age: number; score: number }[] = [];
    const rejected: { routeId: string; reason: string }[] = [];
    const coverage = tx.get<SemanticCoverage>("scope_status", SEMANTIC_COVERAGE_ID)?.data;
    for (const id of new Set([...oldest, ...priority].map(row => row.id))) {
      const item = tx.get<AgendaItem>("agenda", id), agenda = item?.data, saved = agenda && tx.get<ResearchRoute>("route", agenda.routeId), route = saved?.data;
      if (!agenda || !route || agenda.status !== "ready" || route.status !== "ready" || agenda.runId !== tx.head.runId || agenda.branchId !== route.branchId || agenda.problemId !== route.problemId) throw new Error("Research ready agenda index integrity mismatch");
      const problem = tx.get("problem", route.problemId)?.data, branch = tx.get("branch", route.branchId)?.data;
      if (!problem || problem.version !== route.problemVersion || !branch || branch.validityStatus !== "current" || coverage && !coverage.leaves.some(leaf => leaf.branchId === route.branchId && leaf.problemId === route.problemId) || !routeDependenciesReady(tx, route)) {
         transitionRouteInTransaction(store, tx, route.id, saved!.revision, "blocked", "调度前依赖或语义版本不再就绪", { reopenCondition: "依赖与语义版本重新验证", disableRefresh: !!coverage && !coverage.leaves.some(leaf => leaf.branchId === route.branchId && leaf.problemId === route.problemId) });
        rejected.push({ routeId: route.id, reason: "dependency_or_scope_not_ready" }); continue;
      }
      // 优先级由原问题义务计算，不能采用 Planner 提供的任意分数。
      const base = problem.goal.obligations.includes(agenda.obligation) ? obligationCovered(tx, route.problemId, route.branchId, agenda.obligation) ? 0 : 100 : 20;
      const age = ordinal - agenda.lastSelectedOrdinal;
      evaluated.push({ agenda, route, revision: saved!.revision, priority: base, age, score: base * 5 + age });
    }
    if (!evaluated.length) return { selection: null, rejected, retrySelection: oldest.length === 16 || priority.length === 16 };
    const fairness = ordinal % 5 === 0;
    const oldestOrder = (a: typeof evaluated[number], b: typeof evaluated[number]) => a.agenda.lastSelectedOrdinal - b.agenda.lastSelectedOrdinal || a.agenda.createdOrdinal - b.agenda.createdOrdinal || a.agenda.id.localeCompare(b.agenda.id, "en");
    evaluated.sort(fairness ? oldestOrder : (a, b) => b.score - a.score || oldestOrder(a, b));
    const selected = evaluated[0]!;
    const activeRoute = transitionRouteInTransaction(store, tx, selected.route.id, selected.revision, "active", fairness ? "每五次选择的最久等待公平配额" : "原目标缺口优先并按等待选择次数老化", { selectedOrdinal: ordinal });
    tx.head.selectionOrdinal = ordinal;
    const selection = { routeId: activeRoute.id, agendaId: selected.agenda.id, ordinal, fairness, reason: activeRoute.reason, priority: selected.priority, waitingSelections: selected.age, score: selected.score, validityGeneration: tx.head.validityGeneration };
    tx.put("scope_status", `selection-${ordinal}`, { runId: tx.head.runId, category: "route_selection", ...selection, rejected }, 0);
    return { selection, rejected, retrySelection: false };
}
