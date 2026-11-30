import { randomUUID } from "node:crypto";
import { RunStore } from "../storage/store.js";
import { checkTime } from "./clock.js";
export const METRICS = ["planningRounds", "modelRequests", "toolExecutions", "tokens", "timeMs", "costUsd"] as const;
export type Metric = typeof METRICS[number];
export type Demand = Partial<Record<Metric, number>>;
export type Limits = Record<Metric, number | null>;
export interface BudgetConfig { global: Limits; branch: Limits }
export const DEFAULT_LIMITS: Limits = { planningRounds: 16, modelRequests: 128, toolExecutions: 64, tokens: 4000000, timeMs: 600000, costUsd: null };
export const defaultBudget = (): BudgetConfig => ({ global: { ...DEFAULT_LIMITS }, branch: { ...DEFAULT_LIMITS, planningRounds: 4, modelRequests: 48, toolExecutions: 24 } });
export class BudgetError extends Error { constructor(readonly metric: string, readonly level: string, reason = "budget_exhausted") { super(`${reason}: ${level}.${metric}`); this.name = "BudgetError"; } }
export function validateBudget(config: BudgetConfig) {
  for (const limits of [config.global, config.branch]) for (const m of METRICS) if (limits[m] !== null && (!Number.isFinite(limits[m]) || limits[m]! < 0 || m !== "costUsd" && !Number.isSafeInteger(limits[m]))) throw new Error(`Invalid budget limit ${m}`);
}
export function consumed(state: any, branchId?: string): Required<Demand> {
  const sum = Object.fromEntries(METRICS.map(m => [m, 0])) as Required<Demand>;
  for (const r of state.ledger?.reservations ?? []) if (!branchId || r.branchId === branchId) for (const m of METRICS) sum[m] += (r.charged ?? r.demand)[m] ?? 0;
  return sum;
}
/** 同一事务验证两级额度、写入预留和调用意图；不等待外部执行。 */
export function reserve(store: RunStore, branchId: string, kind: string, demand: Demand, intent?: (state: any, id: string) => void) {
  for (const [m, value] of Object.entries(demand)) if (!METRICS.includes(m as Metric) || !Number.isFinite(value) || value < 0) throw new Error("Invalid budget demand");
  const id = `reservation-${randomUUID()}`;
  try {
    store.update("budget_reserved", { id, branchId, kind, demand }, state => {
      checkTime(state);
      const config: BudgetConfig = state.budget ?? defaultBudget(); validateBudget(config);
      for (const [level, limits, used] of [["global", config.global, consumed(state)], ["branch", config.branch, consumed(state, branchId)]] as const) {
        for (const m of METRICS) if (limits[m] !== null && used[m] + (demand[m] ?? 0) > limits[m]! + 1e-10) throw new BudgetError(m, level);
      }
      state.ledger ??= { reservations: [] }; state.ledger.reservations.push({ id, branchId, kind, demand, charged: null, status: "reserved", actual: null });
      intent?.(state, id);
    });
  } catch (error) {
    if (error instanceof BudgetError) store.update("budget_blocked", { branchId, kind, reason: error.message }, s => { s.budgetStop ??= []; s.budgetStop.push({ branchId, kind, metric: error.metric, level: error.level }); });
    throw error;
  }
  return id;
}
export function settle(store: RunStore, id: string, actual: Demand | null, source: string, commit?: (state: any) => void, unknownMetrics: Metric[] = []) {
  store.update("budget_settled", { id, actual, source }, state => {
    const reservation = state.ledger?.reservations.find((r: any) => r.id === id);
    if (!reservation) throw new Error("Missing budget reservation");
    if (reservation.status !== "reserved") return; // 结算幂等，恢复不能重复扣款。
    if (actual) for (const [m, n] of Object.entries(actual)) if (!METRICS.includes(m as Metric) || !Number.isFinite(n) || n < 0) throw new Error("Invalid actual budget usage");
    reservation.charged = { ...reservation.demand, ...(actual ?? {}) };
    reservation.actual = actual; reservation.source = source; reservation.unknownMetrics = unknownMetrics; reservation.status = actual && !unknownMetrics.length ? "settled" : "unknown";
    for (const m of METRICS) if ((reservation.charged[m] ?? 0) > (reservation.demand[m] ?? 0) + 1e-10) { state.budgetBreaches ??= []; state.budgetBreaches.push({ id, metric: m, upperBound: reservation.demand[m] ?? 0, reported: reservation.charged[m] }); }
    commit?.(state);
  });
}
