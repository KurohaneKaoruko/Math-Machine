import { arr, bool, compile, int, lit, map, nullable, num, obj, opt, str, union, type Static } from "@earendil-works/pi-schema";
import { DomainSchema } from "../domain/schemas.js";
import { liveDriver } from "./provider.js";
import { demoDriverFactory } from "../agents/mock.js";
import { createProblem } from "../domain/problems.js";
import { defaultBudget, validateBudget } from "./budget.js";
import { ResearchExecutionSchema } from "../domain/research.js";
import type { DriverFactory, ProblemInput, SolveOptions } from "../workflow/solve.js";
const positive = () => int({ minimum: 1, maximum: 2147483647 });
const rates = () => num({ minimum: 0 });
const envName = () => str({ pattern: "^[A-Z][A-Z0-9_]*$", maxLength: 128 });
const limits = () => obj({ planningRounds: nullable(int({ minimum: 0 })), modelRequests: nullable(int({ minimum: 0 })), toolExecutions: nullable(int({ minimum: 0 })), tokens: nullable(int({ minimum: 0 })), timeMs: nullable(int({ minimum: 0 })), costUsd: nullable(rates()) });
const tools = () => arr(union([lit("math_calculate"), lit("research_read")]), { maxItems: 2, uniqueItems: true });
export const HarnessConfigSchema = obj({
  schemaVersion: lit(1), runRoot: str({ minLength: 1, maxLength: 4096 }),
  provider: union([
    obj({ mode: lit("mock") }),
    obj({ mode: lit("live"), provider: lit("openai"), model: str({ minLength: 1 }), apiKeyEnv: envName(), maxOutputTokens: int({ minimum: 16, maximum: 1000000 }), timeoutMs: positive(),
      pricing: opt(obj({ provider: lit("openai"), model: str({ minLength: 1 }), source: str({ minLength: 1 }), checkedAt: str({ minLength: 1 }), validUntil: str({ minLength: 1 }), input: rates(), cacheRead: rates(), cacheWrite: rates(), output: rates(), reasoning: rates() })) }),
  ]),
  seed: opt(int({ minimum: 0 })), budget: opt(obj({ global: limits(), branch: limits() })),
  concurrency: opt(obj({ roles: int({ minimum: 1, maximum: 32 }), models: int({ minimum: 1, maximum: 32 }), workers: int({ minimum: 1, maximum: 16 }) })),
  maxBranches: opt(int({ minimum: 1, maximum: 64 })), maxPlanningRounds: opt(int({ minimum: 1, maximum: 32 })), stagnationLimit: opt(int({ minimum: 1, maximum: 32 })),
  retry: opt(obj({ maxAttempts: int({ minimum: 1, maximum: 5 }), baseDelayMs: int({ minimum: 0, maximum: 10000 }) })),
  activeTimeLimitMs: opt(positive()), deadline: opt(str({ minLength: 1 })), unattended: opt(bool()),
  permissions: opt(obj({ orchestrator: tools(), solver: tools(), skeptic: tools(), verifier: tools() })),
  redactEnvNames: opt(arr(envName(), { maxItems: 64, uniqueItems: true })),
  execution: opt(ResearchExecutionSchema),
  interpretations: opt(map(arr(DomainSchema, { minItems: 1, maxItems: 16 }))),
});
export type HarnessConfig = Static<typeof HarnessConfigSchema>;
export function parseConfig(value: unknown): HarnessConfig {
  if (!compile(HarnessConfigSchema).check(value)) throw new Error("Invalid versioned JSON configuration; use configs/harness.mock.json and schemas/HarnessConfig.schema.json");
  const config = value as HarnessConfig;
  validateBudget(config.budget ?? defaultBudget());
  if (config.deadline && !Number.isFinite(Date.parse(config.deadline))) throw new Error("Invalid absolute deadline");
  if ((config.execution?.cooldown?.baseMs ?? 60000) > (config.execution?.cooldown?.maxMs ?? 900000)) throw new Error("Invalid research cooldown range");
  return structuredClone(config);
}
export function parseProblemInput(value: unknown): ProblemInput { createProblem(value as ProblemInput, "validation", "solve"); return value as ProblemInput; }
export function configurationForOptions(options: Omit<SolveOptions, "onEvent">, operation: "solve" | "research"): HarnessConfig {
  const config = options.config ? parseConfig(options.config) : parseConfig({ schemaVersion: 1, runRoot: "runs", provider: { mode: "mock" } });
  for (const key of ["seed", "unattended", "maxBranches", "concurrency", "maxPlanningRounds", "stagnationLimit", "budget", "activeTimeLimitMs", "deadline", "retry", "redactEnvNames", "permissions"] as const) if (options[key] !== undefined) (config as any)[key] = options[key];
  if (options.concurrency) config.concurrency = { ...options.concurrency, workers: options.concurrency.workers ?? 2 };
  if (options.permissions) {
    const defaults = operation === "research" ? ["math_calculate", "research_read"] : ["math_calculate"];
    config.permissions = Object.fromEntries((["orchestrator", "solver", "skeptic", "verifier"] as const).map(role => [role, options.permissions?.[role] ?? defaults])) as HarnessConfig["permissions"];
  }
  if (options.domainChoices) config.interpretations = options.domainChoices;
  config.execution = { ...config.execution, ...options.execution, mode: options.execution?.mode ?? config.execution?.mode ?? (operation === "research" ? "continuous" : "bounded") };
  if (operation === "solve" && config.execution.mode === "continuous") throw new Error("Continuous execution requires research, not solve");
  return parseConfig(config);
}
export function driverFactoryFor(config: HarnessConfig): DriverFactory {
  if (config.provider.mode === "mock") return demoDriverFactory;
  liveDriver(config.provider); // 仅本地配置／凭据检查，不发请求；每个角色仍新建独立驱动。
  return () => liveDriver(config.provider as Extract<HarnessConfig["provider"], { mode: "live" }>);
}
export function configuredOptions(config: HarnessConfig, directory: string, problem: ProblemInput): SolveOptions {
  const { provider, runRoot: _root, schemaVersion: _schema, ...runtime } = config;
  return { ...runtime, directory, problem, config, domainChoices: config.interpretations, redactEnvNames: [...(config.redactEnvNames ?? []), ...(provider.mode === "live" ? [provider.apiKeyEnv] : [])], driverFactory: driverFactoryFor(config) };
}
