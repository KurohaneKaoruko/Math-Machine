import { parseRecord, type Records } from "../domain/schemas.js";
import { RunStore, digest } from "../storage/store.js";
import { ArtifactStore } from "../storage/artifacts.js";
import { runtimeIdentity } from "./identity.js";
import { WORKER_VERSION } from "../tools/worker.js";
import { validateBudget, consumed, METRICS } from "./budget.js";
import { validateProofGraph } from "../verification/graph.js";
export function configuration(state: any) {
  return Object.fromEntries(["budget", "seed", "maxBranches", "maxPlanningRounds", "stagnationLimit", "concurrency", "retry", "activeTimeLimitMs", "deadline", "toolVersions", "config", "permissions", "redactEnvNames", "strategy"].map(k => [k, state[k] ?? null]));
}
export function validateRecovery(store: RunStore) {
  store.verify(); const state = store.snapshot(), identity = runtimeIdentity();
  if (state.identity?.harness !== identity.harness || state.identity?.piVersion !== identity.piVersion || state.identity?.schemaVersion !== identity.schemaVersion) throw new Error("Incompatible runtime version; explicit migration or new run required");
  if (digest(state.toolVersions ?? {}) !== digest({ math_calculate: WORKER_VERSION })) throw new Error("Incompatible tool versions; explicit migration or new run required");
  if (state.configurationDigest !== digest(configuration(state))) throw new Error("Configuration digest mismatch; resume must not reset budgets/configuration");
  validateBudget(state.budget);
  const names: Record<string, keyof Records> = { problems: "ProblemRevision", branches: "Branch", tasks: "Task", plans: "PlanRevision", claims: "ClaimRevision", reviews: "Review", attempts: "ExecutionAttempt", evidence: "Evidence" };
  const ids = new Set<string>();
  for (const [key, schema] of Object.entries(names)) {
    if (!Array.isArray(state[key])) throw new Error(`Missing recovery records ${key}`);
    for (const value of state[key]) { parseRecord(schema, value); if (value.runId !== state.runId || ids.has(value.id)) throw new Error("Invalid run record identity"); ids.add(value.id); }
  }
  new ArtifactStore(store.directory).verifyAll(state.artifacts); validateProofGraph(state);
  const reservations = state.ledger?.reservations ?? [], reservationIds = new Set();
  for (const r of reservations) {
    if (reservationIds.has(r.id) || !["reserved", "settled", "unknown"].includes(r.status)) throw new Error("Corrupt budget ledger identity/status"); reservationIds.add(r.id);
    for (const values of [r.demand, r.charged ?? {}, r.actual ?? {}]) for (const [k, n] of Object.entries(values)) if (!METRICS.includes(k as any) || typeof n !== "number" || !Number.isFinite(n) || n < 0) throw new Error("Corrupt budget ledger usage");
  }
  for (const a of state.attempts) if (!reservationIds.has(state.attemptReservations?.[a.id])) throw new Error("Attempt has no committed budget reservation");
  const usage = consumed(state); if (!Object.values(usage).every(Number.isFinite)) throw new Error("Invalid reconstructed ledger totals");
  if (!["running", "created", "paused", "pausing", "cancelling", "awaiting_input", "failed"].includes(state.lifecycle)) throw new Error("Terminal runs are read-only; create a derived run instead");
  return { state, usage };
}
