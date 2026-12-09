import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { configuredOptions, parseConfig, type HarnessConfig } from "../runtime/config.js";
import { resourceSummary } from "../runtime/resources.js";
import { solve, singleSolve, type DriverFactory } from "../workflow/solve.js";
import { atomicWrite } from "../storage/artifacts.js";
import { redactor } from "../storage/redaction.js";
import { runtimeIdentity } from "../runtime/identity.js";
import { coreSuite, suiteDigest } from "./suite.js";
import { judgeFixture } from "./oracle.js";
import { metricsFor, type EvaluationRow } from "./metrics.js";
import { digest } from "../storage/store.js";
import { defaultBudget } from "../runtime/budget.js";
import { inspectRun } from "../runtime/control-channel.js";
export interface EvaluateOptions { suite: string; config: HarnessConfig; directory?: string; live?: boolean; signal?: AbortSignal; driverFactory?: DriverFactory; compareBaseline?: boolean }
export function comparisonEnvelope(config: HarnessConfig, problem: unknown) {
  return { problem, provider: config.provider, seed: config.seed ?? 1, permissions: config.permissions ?? { orchestrator: ["math_calculate"], solver: ["math_calculate"], skeptic: ["math_calculate"], verifier: ["math_calculate"] }, budget: config.budget ?? defaultBudget(), concurrency: config.concurrency ?? { roles: 4, models: 2 }, activeTimeLimitMs: config.activeTimeLimitMs ?? null, deadline: config.deadline ?? null, retry: config.retry ?? { maxAttempts: 2, baseDelayMs: 50 }, maxPlanningRounds: config.maxPlanningRounds ?? 2, maxBranches: config.maxBranches ?? 4, stagnationLimit: config.stagnationLimit ?? 2, gate: "same_checkClaim_exact_domain_goal_dependency_checks;single_has_no_model_reviewers" };
}
export function resourceDelta(multi: EvaluationRow["resources"], single: EvaluationRow["resources"], accountingComplete = true) {
  return Object.fromEntries((["modelRequests", "toolExecutions", "activeTimeMs", "providerTokens", "billedCostUsd", "estimatedCostUsd"] as const).map(key => [key, !accountingComplete || multi[key] === null || single[key] === null ? null : Number(multi[key]) - Number(single[key])]));
}
export async function evaluate(options: EvaluateOptions) {
  if (options.suite !== "core") throw new Error("Unknown versioned suite; available: core");
  const requestedConfig = parseConfig(options.config);
  const config = parseConfig({ ...requestedConfig, budget: requestedConfig.budget ?? defaultBudget(), execution: { ...requestedConfig.execution, mode: "bounded" } });
  if (config.provider.mode === "live" && (!options.live || config.budget?.global.costUsd == null || !config.activeTimeLimitMs)) throw new Error("Live evaluation requires --live, explicit hard USD budget and activeTimeLimitMs");
  if (config.provider.mode === "mock" && options.live) throw new Error("--live rejects Mock configuration");
  const evaluationId = `evaluation-${randomUUID()}`, directory = resolve(options.directory ?? join(config.runRoot, evaluationId));
  // Validate actual Provider before creating any evaluation directory.
  const firstOptions = configuredOptions(config, join(directory, "preflight"), coreSuite.mathematical[0]!.problem);
  if (existsSync(directory) && readdirSync(directory).length) throw new Error("Evaluation directory must be empty");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  // Local audit receipts need their structural run references, not paths in
  // free-form model/tool text. Web and document exports use stricter redaction.
  const sanitize = redactor((firstOptions.redactEnvNames ?? []).map(name => process.env[name] ?? ""), process.env, { preserveStructuralPaths: true });
  const rows: EvaluationRow[] = [];
  const baselineRows: EvaluationRow[] = [], pairs: { fixtureId: string; order: string[]; envelope: ReturnType<typeof comparisonEnvelope>; envelopeSha256: string; multiRunId: string | null; singleRunId: string | null; resourceDeltaMultiMinusSingle: ReturnType<typeof resourceDelta> }[] = [];
  for (const [index, fixture] of coreSuite.mathematical.entries()) {
    options.signal?.throwIfAborted();
    const order = !options.compareBaseline ? ["multi"] : index % 2 ? ["single", "multi"] : ["multi", "single"];
    const states: Record<string, any> = {}, pairRows: Record<string, EvaluationRow> = {};
    for (const mode of order) {
      const runDirectory = join(directory, mode, fixture.id), start = performance.now();
      let state: any, executionError: string | undefined, resourceAccountingComplete = true;
      try { state = await (mode === "single" ? singleSolve : solve)({ ...firstOptions, problem: fixture.problem, directory: runDirectory, signal: options.signal, driverFactory: options.driverFactory ?? firstOptions.driverFactory }); }
      catch (error) {
        executionError = sanitize(String(error));
        try { state = inspectRun(runDirectory); }
        catch { resourceAccountingComplete = false; state = { lifecycle: "failed", mathematicalOutcome: "unresolved", terminationReason: "evaluation_execution_error", claims: [], attempts: [] }; }
      }
      states[mode] = state;
      const row: EvaluationRow = { fixtureId: fixture.id, inScope: fixture.inScope, runId: state.runId ?? null, directory: runDirectory, lifecycle: executionError ? "failed" : state.lifecycle, mathematicalOutcome: state.mathematicalOutcome, terminationReason: executionError ? "evaluation_execution_error" : state.terminationReason, ...(executionError ? { error: executionError } : {}), resourceAccountingComplete, judgment: judgeFixture(fixture, state), resources: resourceSummary(state), durationMs: performance.now() - start };
      pairRows[mode] = row; (mode === "single" ? baselineRows : rows).push(row);
    }
    if (options.compareBaseline) {
      const envelope = comparisonEnvelope(config, fixture.problem), a = states.multi, b = states.single;
      if (a.runId && b.runId) {
        for (const key of ["inputDigest", "seed", "permissions", "budget", "concurrency", "config", "execution", "activeTimeLimitMs", "deadline", "toolVersions"]) if (digest(a[key] ?? null) !== digest(b[key] ?? null)) throw new Error(`Comparison invariant failed: ${key}`);
        if (a.roleSessions.some((s: any) => s.origin === "live") || b.roleSessions.some((s: any) => s.origin === "live")) {
          const models = new Set([...a.roleSessions, ...b.roleSessions].map((s: any) => `${s.origin}/${s.provider}/${s.model}`));
          if (models.size > 1) throw new Error("Comparison Provider/model mismatch");
        }
      }
      pairs.push({ fixtureId: fixture.id, order, envelope, envelopeSha256: digest(envelope), multiRunId: a.runId ?? null, singleRunId: b.runId ?? null, resourceDeltaMultiMinusSingle: resourceDelta(pairRows.multi!.resources, pairRows.single!.resources, pairRows.multi!.resourceAccountingComplete !== false && pairRows.single!.resourceAccountingComplete !== false) });
    }
    atomicWrite(directory, "progress.json", JSON.stringify(sanitize({ evaluationId, suiteDigest: suiteDigest(), rows, baselineRows, pairs }), null, 2) + "\n");
  }
  const result = sanitize({ schemaVersion: 1, evaluationId, directory, suite: { id: coreSuite.id, version: coreSuite.version, sha256: suiteDigest(), total: coreSuite.mathematical.length }, identity: runtimeIdentity(), config, origin: options.driverFactory ? "custom_driver_see_run_roleSessions" : config.provider.mode === "mock" ? "mock_roles+real_math_worker" : "live_provider+real_math_worker", limitations: ["Mock／脚本化响应不衡量真实模型推理质量，也不证明多 Agent 优势。", "手算 oracle 覆盖固定测试集，不是一般定理证明内核；manual 项仍计入总体分母。", "工程完成率与数学解决率分开；未知费用为 null，资源上限不等于实耗。", "两模式使用独立运行、相同每题总预算上限；单 Agent 只有 Solver，没有模型审查者，但共享同一确定性数学门禁。按题交替先后顺序，固定绝对 deadline 可能带来次序偏差。"], rows, metrics: metricsFor(rows), comparison: options.compareBaseline ? { baseline: "one_reused_real_Pi_solver_per_problem_no_other_roles", sharedEnvelope: true, pairs, rows: baselineRows, metrics: metricsFor(baselineRows), resourceDeltaMultiMinusSingle: Object.fromEntries(Object.keys(metricsFor(rows).resources).map(key => { const a = (metricsFor(rows).resources as any)[key], b = (metricsFor(baselineRows).resources as any)[key]; return [key, a === null || b === null ? null : a - b]; })) } : null });
  atomicWrite(directory, "suite.json", JSON.stringify(coreSuite, null, 2) + "\n");
  atomicWrite(directory, "requested-config.json", JSON.stringify(sanitize(requestedConfig), null, 2) + "\n");
  atomicWrite(directory, "evaluation.json", JSON.stringify(result, null, 2) + "\n");
  atomicWrite(directory, "evaluation.md", `# 数学评估（${result.origin}）\n\n测试集：${coreSuite.id} ${coreSuite.version}；SHA-256：${suiteDigest()}\n\n${result.limitations.join("\n\n")}\n\n## 指标（均显式给出分母）\n\n\`\`\`json\n${JSON.stringify({ multi: result.metrics, baseline: result.comparison?.metrics ?? null, resourceDeltaMultiMinusSingle: result.comparison?.resourceDeltaMultiMinusSingle ?? null }, null, 2)}\n\`\`\`\n\n每题工程状态、数学结果、独立 oracle 判断、目录与资源详见 evaluation.json。\n`);
  return result;
}
