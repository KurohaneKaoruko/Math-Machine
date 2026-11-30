import { randomUUID } from "node:crypto";
import { BudgetError, METRICS, type Demand, type Limits } from "../runtime/budget.js";
import { validateDemand, type ReservationInput } from "../storage/research-ledger.js";
import type { ResearchStore, ResearchTransaction } from "../storage/research-store.js";
import { readAuthorization } from "./authorization.js";
import { checkResearchTime } from "./clock.js";
import { assertResearchValidity } from "./validity.js";

export class ResearchBudgetError extends BudgetError {
  get local() { return this.level === "epoch"; }
}
/** 原子检查三级额度并提交意图；方法路线不是新的累计预算作用域。 */
export function reserveResearch(store: ResearchStore, input: Omit<ReservationInput, "id"> & { id?: string }, intent?: (transaction: ResearchTransaction, reservationId: string) => void, actionKey?: string) {
  const demand = input.demand; validateDemand(demand);
  const id = input.id ?? `reservation-${randomUUID()}`;
  return store.transact("research_budget_reserved", { ...input, id: actionKey ? input.id ?? null : id }, tx => {
    assertResearchValidity(tx);
    if (!["created", "running"].includes(tx.head.lifecycle)) throw new Error("Research lifecycle does not allow new reservations");
    const branch = tx.get("branch", input.branchId), epoch = tx.get("epoch", input.epochId);
    if (!branch || branch.data.runId !== tx.head.runId || !epoch || epoch.data.runId !== tx.head.runId || epoch.data.branchId !== input.branchId || ["completed", "interrupted"].includes(epoch.data.phase)) throw new Error("Invalid research reservation branch/epoch scope");
    const policy = readAuthorization(tx).policy;
    checkResearchTime(tx, input.epochId);
    const epochLimits: Limits = { planningRounds: policy.epoch.planningRounds, modelRequests: policy.epoch.modelRequests, toolExecutions: policy.epoch.toolExecutions, tokens: null, timeMs: null, costUsd: null };
    for (const [level, scope, limits] of [["global", tx.head.runId, policy.budget.global], ["branch", input.branchId, policy.budget.branch], ["epoch", input.epochId, epochLimits]] as const) {
      const used = tx.usage(level, scope);
      for (const metric of METRICS) if (limits[metric] !== null && used[metric] + (demand[metric] ?? 0) > limits[metric]! + 1e-10) throw new ResearchBudgetError(metric, level, level === "epoch" ? "epoch_budget_exhausted" : "cumulative_budget_exhausted");
    }
    tx.reserve({ ...input, id }); intent?.(tx, id); return id;
  }, { ...(actionKey ? { actionKey } : {}) }).result;
}
export function settleResearch(store: ResearchStore, reservationId: string, actual: Demand | null, source: string, commit?: (transaction: ResearchTransaction) => void, unknownMetrics: (keyof Limits)[] = []) {
  return store.transact("research_budget_settled", { reservationId, actual, source, unknownMetrics }, tx => {
    const reservation = tx.get("reservation", reservationId); if (!reservation) throw new Error("Missing research reservation");
    if (reservation.data.status !== "reserved") return reservation.data;
    const result = tx.settle(reservationId, actual, source, unknownMetrics); commit?.(tx); return result;
  }).result;
}
