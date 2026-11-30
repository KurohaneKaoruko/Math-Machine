import { consumed } from "./budget.js";
import { activeTime } from "./clock.js";
export function resourceSummary(state: any) {
  const attempts = state.attempts ?? [], live = attempts.filter((a: any) => a.kind === "model" && a.origin === "live");
  const unknownUsage = live.filter((a: any) => !a.usageKnown), unknownPrices = live.filter((a: any) => a.output?.usage?.costEstimateUsd == null);
  const tokenSubtotal = live.reduce((n: number, a: any) => n + (a.usageKnown ? a.output?.usage?.tokens ?? 0 : 0), 0);
  const estimatedSubtotal = live.reduce((n: number, a: any) => n + (a.output?.usage?.costEstimateUsd ?? 0), 0);
  const unknown = (state.ledger?.reservations ?? []).filter((r: any) => ["unknown", "reserved"].includes(r.status));
  return {
    accounting: "chargedOrReservedUpperBounds_not_all_actual_usage", chargedOrReserved: consumed(state), configuredLimits: state.budget ?? null,
    modelRequests: attempts.filter((a: any) => a.kind === "model").length, toolExecutions: attempts.filter((a: any) => a.kind === "math_tool").length,
    activeTimeMs: activeTime(state.clock), providerTokens: unknownUsage.length ? null : tokenSubtotal, knownProviderTokensSubtotal: tokenSubtotal,
    billedCostUsd: live.length ? null : 0, costSource: live.length ? "provider_bill_unavailable" : "mock_simulation_no_provider_billing",
    estimatedCostUsd: unknownPrices.length ? null : estimatedSubtotal, knownEstimatedCostSubtotalUsd: estimatedSubtotal,
    reservedUnknownTokensUpper: unknown.reduce((n: number, r: any) => n + ((r.unknownMetrics?.includes("tokens") || r.status === "reserved") ? r.demand.tokens ?? 0 : 0), 0),
    reservedCostUpperUsd: live.some((a: any) => a.reservedCostUsd == null) ? null : live.reduce((n: number, a: any) => n + (a.reservedCostUsd ?? 0), 0),
    unknownUsageAttemptIds: unknownUsage.map((a: any) => a.id), unknownReservationIds: unknown.map((r: any) => r.id),
  };
}
