import { METRICS, type Demand, type Metric } from "../runtime/budget.js";
import { assertJson } from "../domain/schemas.js";
import { digest } from "./store.js";

export type UsageLevel = "global" | "branch" | "epoch";
export type UsageTotals = Record<Metric, number>;
export interface ResearchReservation {
  schemaVersion: 1; id: string; runId: string; branchId: string; epochId: string; kind: string;
  demand: Demand; charged: Demand | null; actual: Demand | null;
  status: "reserved" | "settled" | "unknown"; source: string; unknownMetrics: Metric[]; breaches: Metric[];
}
export type ReservationInput = Pick<ResearchReservation, "id" | "branchId" | "epochId" | "kind" | "demand">;
export const emptyUsage = (): UsageTotals => ({ planningRounds: 0, modelRequests: 0, toolExecutions: 0, tokens: 0, timeMs: 0, costUsd: 0 });
export const usageRecordId = (level: UsageLevel, scope: string) => `usage-${digest({ level, scope })}`;
export function validateDemand(value: unknown): asserts value is Demand {
  assertJson(value);
  if (!value || Array.isArray(value) || typeof value !== "object") throw new Error("Invalid research budget demand");
  for (const [key, amount] of Object.entries(value)) if (!METRICS.includes(key as Metric) || typeof amount !== "number" || !Number.isFinite(amount) || amount < 0 || amount > Number.MAX_SAFE_INTEGER || !["costUsd", "timeMs"].includes(key) && !Number.isSafeInteger(amount)) throw new Error(`Invalid research budget demand: ${key}`);
}
export function validateReservation(value: unknown): asserts value is ResearchReservation {
  assertJson(value);
  const record = value as unknown as ResearchReservation;
  if (!record || typeof record !== "object" || record.schemaVersion !== 1 || !["reserved", "settled", "unknown"].includes(record.status)) throw new Error("Invalid research reservation");
  for (const key of ["id", "runId", "branchId", "epochId", "kind", "source"] as const) if (typeof record[key] !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(record[key])) throw new Error(`Invalid reservation ${key}`);
  validateDemand(record.demand);
  if (record.charged !== null) validateDemand(record.charged);
  if (record.actual !== null) validateDemand(record.actual);
  for (const list of [record.unknownMetrics, record.breaches]) if (!Array.isArray(list) || new Set(list).size !== list.length || list.some(m => !METRICS.includes(m))) throw new Error("Invalid reservation metrics");
  if (record.status === "reserved" && (record.charged !== null || record.actual !== null) || record.status !== "reserved" && record.charged === null) throw new Error("Invalid reservation settlement state");
}
export function reservationScopes(record: ResearchReservation): [UsageLevel, string][] { return [["global", record.runId], ["branch", record.branchId], ["epoch", record.epochId]]; }
