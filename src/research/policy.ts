import type { Static } from "@earendil-works/pi-schema";
import type { ResearchContextLimitsSchema, ResearchStorageLimitsSchema } from "../domain/research.js";
import { defaultBudget, validateBudget, type BudgetConfig, type Limits } from "../runtime/budget.js";
import type { HarnessConfig } from "../runtime/config.js";
import type { PricingPolicy } from "../runtime/pricing.js";

export const UNLIMITED_RESEARCH_LIMITS: Readonly<Limits> = Object.freeze({ planningRounds: null, modelRequests: null, toolExecutions: null, tokens: null, timeMs: null, costUsd: null });
export interface ExecutionPolicy {
  mode: "continuous" | "bounded";
  provider: { mode: "mock" } | { mode: "live"; provider: "openai"; model: string };
  pricing: PricingPolicy | null;
  budget: BudgetConfig;
  allowUnboundedSpend: boolean;
  epoch: { planningRounds: number; modelRequests: number; toolExecutions: number; activeTimeLimitMs: number; maxRoleTurns: number; maxOutputRepairs: number };
  context: Static<typeof ResearchContextLimitsSchema>;
  storage: Static<typeof ResearchStorageLimitsSchema>;
  maxActiveRoutes: number;
  activeTimeLimitMs: number | null;
  deadline: string | null;
  progressIntervalMs: number;
  checkpointIntervalMs: number;
  cleanupTimeoutMs: number;
  cooldown: { baseMs: number; maxMs: number };
}

/** 仅解析策略；公共入口在控制器与双格式契约完成后才切换默认行为。 */
export function resolveExecutionPolicy(config: HarnessConfig, operation: "solve" | "research" | "evaluate"): ExecutionPolicy {
  const execution = config.execution ?? {};
  if (operation === "solve" && execution.mode === "continuous") throw new Error("Continuous execution requires research, not solve");
  const mode = operation === "evaluate" ? "bounded" : execution.mode ?? (operation === "research" ? "continuous" : "bounded");
  const budget = structuredClone(config.budget ?? (mode === "bounded" ? defaultBudget() : { global: { ...UNLIMITED_RESEARCH_LIMITS }, branch: { ...UNLIMITED_RESEARCH_LIMITS } }));
  validateBudget(budget);
  return {
    mode, budget, allowUnboundedSpend: execution.allowUnboundedSpend ?? false,
    provider: config.provider.mode === "mock" ? { mode: "mock" } : { mode: "live", provider: config.provider.provider, model: config.provider.model },
    pricing: config.provider.mode === "live" ? structuredClone(config.provider.pricing ?? null) : null,
    epoch: { planningRounds: config.maxPlanningRounds ?? 2, modelRequests: 48, toolExecutions: 24, activeTimeLimitMs: 120000, maxRoleTurns: 12, maxOutputRepairs: 1, ...execution.epoch },
    context: { maxBytes: 65536, maxRecords: 128, readLimit: 50, maxReadsPerTask: 16, readTimeoutMs: 5000, ...execution.context },
    storage: { maxStorageBytes: null, minFreeBytes: 64 * 1024 * 1024, ...execution.storage },
    maxActiveRoutes: execution.maxActiveRoutes ?? 4,
    activeTimeLimitMs: config.activeTimeLimitMs ?? null, deadline: config.deadline ?? null,
    progressIntervalMs: execution.progressIntervalMs ?? 5000, checkpointIntervalMs: execution.checkpointIntervalMs ?? 30000,
    cleanupTimeoutMs: execution.cleanupTimeoutMs ?? 10000,
    cooldown: { baseMs: 60000, maxMs: 900000, ...execution.cooldown },
  };
}
