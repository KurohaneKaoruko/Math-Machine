import { randomUUID } from "node:crypto";
import { arr, compile, obj, opt, str } from "@earendil-works/pi-schema";
import { JsonSchema } from "../domain/schemas.js";
import { parseResearchRecord, RouteMethodSchema, PublicReferenceSchema, type ResearchRoute, type AgendaItem, type PublicReference } from "../domain/research.js";
import { ResearchStore, type ResearchTransaction, type RecordKind } from "../storage/research-store.js";
import { domainMetadataId } from "../storage/domain-keys.js";
import { digest } from "../storage/store.js";
import { readAuthorization } from "./authorization.js";
import { assertResearchValidity } from "./validity.js";

const id = () => str({ minLength: 1, maxLength: 128, pattern: "^[A-Za-z0-9][A-Za-z0-9_.:-]*$" });
const text = () => str({ minLength: 1, maxLength: 100000 });
export const RouteProposalSchema = obj({
  problemId: id(), branchId: id(), goal: text(), method: RouteMethodSchema, parameters: JsonSchema,
  assumptions: arr(text(), { maxItems: 128, uniqueItems: true }), dependsOn: arr(id(), { maxItems: 128, uniqueItems: true }),
  reason: text(), obligation: text(), parentRouteId: opt(id()), reopenCondition: opt(text()),
  sourceRefs: arr(PublicReferenceSchema, { maxItems: 128 }),
});
export interface RouteProposal {
  problemId: string; branchId: string; goal: string; method: ResearchRoute["method"]; parameters: any;
  assumptions: string[]; dependsOn: string[]; reason: string; obligation: string;
  parentRouteId?: string; reopenCondition?: string; sourceRefs: PublicReference[];
}
interface AgendaCounters { runId: string; category: "agenda_counters"; activeRoutes: number }
const countersId = "agenda-counters";
export class ResearchRouteError extends Error { constructor(readonly reason: "duplicate_route" | "route_capacity" | "route_dependencies" | "route_scope" | "route_transition", message: string) { super(message); } }
function counters(tx: ResearchTransaction): AgendaCounters {
  const value = tx.get<AgendaCounters>("scope_status", countersId)?.data ?? { runId: tx.head.runId, category: "agenda_counters", activeRoutes: 0 };
  if (value.runId !== tx.head.runId || !Number.isSafeInteger(value.activeRoutes) || value.activeRoutes < 0) throw new Error("Research agenda counter integrity mismatch");
  return value;
}
function requireAgendaScope(tx: ResearchTransaction, problemId: string, branchId: string, assumptions: string[]) {
  assertResearchValidity(tx);
  const problem = tx.get("problem", problemId)?.data, branch = tx.get("branch", branchId)?.data;
  if (!["created", "running"].includes(tx.head.lifecycle) || !problem || problem.runId !== tx.head.runId || !branch || branch.runId !== tx.head.runId || branch.problemId !== problemId || branch.validityStatus !== "current" || digest([...assumptions].sort()) !== digest([...branch.assumptions].sort())) throw new ResearchRouteError("route_scope", "Research route cannot merge or change semantic problem/branch assumptions");
  return { problem, branch };
}
export function routeDependenciesReady(tx: Pick<ResearchTransaction, "head" | "get">, route: Pick<ResearchRoute, "dependsOn" | "problemId" | "branchId" | "runId">) {
  let ready = true;
  for (const id of route.dependsOn) {
    const found = (["claim", "evidence", "task", "route"] as const).map(kind => ({ kind, record: tx.get(kind, id) })).filter(value => value.record);
    if (found.length !== 1) throw new ResearchRouteError("route_scope", "Missing or ambiguous route dependency");
    const { kind, record } = found[0]!, data = record!.data;
    if (data.runId !== route.runId || data.problemId !== route.problemId || data.branchId !== route.branchId) throw new ResearchRouteError("route_scope", "Cross-assumption route dependency requires explicit scope validation; unconditional reuse is forbidden");
    if (kind === "claim") ready &&= data.validityStatus === "current" && data.kind === "established" && data.coverage.complete;
    else if (kind === "evidence") ready &&= data.validityStatus === "current";
    else if (kind === "task") ready &&= data.executionStatus === "succeeded" && data.taskOutcome === "established" && tx.get("scope_status", domainMetadataId("staleTask", id))?.data.value !== true;
    else ready &&= data.status === "satisfied";
  }
  return ready;
}
function checkSources(tx: ResearchTransaction, input: RouteProposal) {
  for (const ref of input.sourceRefs) {
    const record = tx.get(ref.kind, ref.id), data = record?.data;
    if (!record || record.revision !== ref.version || record.sha256 !== ref.sha256 || ref.validityGeneration !== tx.head.validityGeneration || data.runId !== tx.head.runId || data.problemId !== undefined && data.problemId !== input.problemId || data.branchId !== undefined && data.branchId !== input.branchId) throw new ResearchRouteError("route_scope", "Invalid route source reference/version/scope");
  }
}
/** 方法路线拥有自己的身份和历史；不创建、覆盖或合并语义分支。 */
export function proposeResearchRoute(store: ResearchStore, value: unknown, actionKey?: string) {
  const validator = compile(RouteProposalSchema); if (!validator.check(value)) throw new Error(`Invalid route proposal: ${JSON.stringify(validator.errors(value))}`);
  const input = structuredClone(value) as RouteProposal;
  return store.transact("research_route_proposed", input, tx => proposeRouteInTransaction(tx, input), actionKey ? { actionKey } : {});
}
export function proposeRouteInTransaction(tx: ResearchTransaction, input: RouteProposal) {
    if (!compile(RouteProposalSchema).check(input)) throw new Error("Invalid route proposal");
    const { problem } = requireAgendaScope(tx, input.problemId, input.branchId, input.assumptions); checkSources(tx, input);
    if (input.parentRouteId) {
      const parent = tx.get<ResearchRoute>("route", input.parentRouteId)?.data;
      if (!parent || parent.runId !== tx.head.runId || parent.problemId !== input.problemId || parent.branchId !== input.branchId) throw new ResearchRouteError("route_scope", "Invalid route parent scope");
    }
    const fingerprint = digest({ problemId: input.problemId, problemVersion: problem.version, assumptions: [...input.assumptions].sort(), target: { goalKind: problem.goal.kind, obligation: input.obligation }, method: input.method, parameters: input.parameters, dependsOn: [...input.dependsOn].sort() });
    const indexId = `route-${fingerprint}`, prior = tx.get("fingerprint", indexId);
    if (prior) throw new ResearchRouteError("duplicate_route", `Known research route: ${prior.data.routeId}; use changed inputs or an explicit reopening basis`);
    const id = `route-${randomUUID()}`, ordinal = tx.head.counts.routes + 1;
    if (!Number.isSafeInteger(ordinal)) throw new ResearchRouteError("route_capacity", "Research route ordinal capacity exhausted");
    const scope = { runId: tx.head.runId, problemId: input.problemId, branchId: input.branchId, dependsOn: input.dependsOn };
    const ready = routeDependenciesReady(tx, scope);
    const route = parseResearchRecord("ResearchRoute", { schemaVersion: 1, ...scope, id, problemVersion: problem.version, goal: input.goal, method: input.method, parameters: input.parameters, assumptions: input.assumptions, fingerprint, status: ready ? "ready" : "blocked", reason: input.reason, parentRouteId: input.parentRouteId ?? null, reopenCondition: input.reopenCondition ?? (ready ? null : "所需依赖经当前有效验证"), createdOrdinal: ordinal, lastSelectedOrdinal: 0, attempts: 0, stagnantRounds: 0, nextWakeAt: null, lastProgressAt: null });
    const agenda = parseResearchRecord("AgendaItem", { schemaVersion: 1, ...scope, id: `agenda-${digest({ routeId: id, obligation: input.obligation })}`, routeId: id, obligation: input.obligation, sourceRefs: input.sourceRefs, status: ready ? "ready" : "blocked", priority: problem.goal.obligations.includes(input.obligation) ? 100 : 20, createdOrdinal: ordinal, lastSelectedOrdinal: 0 });
    tx.put("route", id, route, 0); tx.put("agenda", agenda.id, agenda, 0); tx.put("fingerprint", indexId, { runId: tx.head.runId, category: "route_fingerprint", routeId: id, fingerprint }, 0);
    tx.put("scope_status", domainMetadataId("routeRefresh", id), { ...scope, routeId: id, category: "route_refresh", status: ready ? "route_refresh_inactive" : "route_refresh_available" }, 0);
    for (const dependency of input.dependsOn) {
      const kind = (["claim", "evidence", "task", "route"] as RecordKind[]).find(kind => tx.get(kind, dependency))!;
      tx.link("route", id, "route_dependency", kind, dependency);
    }
    return { route, agenda };
}
const allowedTransitions: Record<ResearchRoute["status"], ResearchRoute["status"][]> = {
  ready: ["active", "blocked", "cooling", "exhausted", "satisfied"], active: ["ready", "blocked", "cooling", "exhausted", "satisfied"],
  cooling: ["blocked", "exhausted", "satisfied"], blocked: ["cooling", "exhausted", "satisfied"], exhausted: [], satisfied: [],
};
export function transitionResearchRoute(store: ResearchStore, routeId: string, expectedRevision: number, status: ResearchRoute["status"], reason: string, options: { reopenCondition?: string | null; nextWakeAt?: string | null } = {}) {
  return store.transact("research_route_transition", { routeId, expectedRevision, status, reason, ...options }, tx => transitionRouteInTransaction(store, tx, routeId, expectedRevision, status, reason, options));
}
export function transitionRouteInTransaction(store: ResearchStore, tx: ResearchTransaction, routeId: string, expectedRevision: number, status: ResearchRoute["status"], reason: string, options: { reopenCondition?: string | null; nextWakeAt?: string | null; selectedOrdinal?: number; reopening?: boolean; permanentFailure?: boolean; disableRefresh?: boolean } = {}) {
    const saved = tx.get<ResearchRoute>("route", routeId); if (!saved || saved.revision !== expectedRevision) throw new Error("Research route version conflict");
    const route = saved.data;
    if (["active", "ready", "satisfied"].includes(status)) requireAgendaScope(tx, route.problemId, route.branchId, route.assumptions);
    else { assertResearchValidity(tx); if (route.runId !== tx.head.runId || !["created", "running"].includes(tx.head.lifecycle)) throw new ResearchRouteError("route_scope", "Invalid route transition scope/lifecycle"); }
    if (!(allowedTransitions[route.status]?.includes(status) || options.reopening && status === "ready" && ["cooling", "blocked"].includes(route.status)) || !reason.trim()) throw new ResearchRouteError("route_transition", "Research route transition requires a legal state and an explicit reason");
    if (status === "active" && !routeDependenciesReady(tx, route)) throw new ResearchRouteError("route_dependencies", "Research route dependencies are not currently ready");
    const count = counters(tx), active = count.activeRoutes + (status === "active" ? 1 : 0) - (route.status === "active" ? 1 : 0);
    if (active < 0 || active > readAuthorization(tx).policy.maxActiveRoutes) throw new ResearchRouteError("route_capacity", "Active research route capacity is occupied; historical routes do not count");
    const { selectedOrdinal, reopening: _reopening, permanentFailure, disableRefresh, ...changes } = options;
    if (selectedOrdinal !== undefined && (status !== "active" || selectedOrdinal !== tx.head.selectionOrdinal + 1)) throw new ResearchRouteError("route_transition", "Invalid route selection ordinal");
    const updated = parseResearchRecord("ResearchRoute", { ...route, ...changes, status, reason, ...(selectedOrdinal === undefined ? {} : { lastSelectedOrdinal: selectedOrdinal, attempts: route.attempts + 1 }) });
    tx.put("route", routeId, updated, saved.revision);
    tx.put("scope_status", domainMetadataId("routeRefresh", routeId), { runId: tx.head.runId, problemId: route.problemId, branchId: route.branchId, routeId, category: "route_refresh", status: permanentFailure ? "route_refresh_permanent" : !disableRefresh && ["cooling", "blocked", "exhausted"].includes(status) ? "route_refresh_available" : "route_refresh_inactive" });
    if (active !== count.activeRoutes) tx.put("scope_status", countersId, { ...count, activeRoutes: active });
    const items = store.list<AgendaItem>({ kind: "agenda", routeId, limit: 128 });
    if (items.length !== 1) throw new Error("Research route agenda index integrity mismatch");
    for (const item of items) tx.put("agenda", item.id, { ...item.data, ...(selectedOrdinal === undefined ? {} : { lastSelectedOrdinal: selectedOrdinal }), status: status === "active" ? "active" : status === "ready" ? "ready" : status === "satisfied" ? "satisfied" : "blocked" }, item.revision);
    return updated;
}
