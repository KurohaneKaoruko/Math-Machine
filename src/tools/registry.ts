import { randomUUID } from "node:crypto";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { compile, obj, str, oneOf, opt, arr, int, map } from "@earendil-works/pi-schema";
import { ExpressionSchema, JsonSchema, parseRecord } from "../domain/schemas.js";
import { RunStore, digest, cleanJson } from "../storage/store.js";
import { ArtifactStore } from "../storage/artifacts.js";
import { runMath, WORKER_VERSION, DEFAULT_WORKER_LIMITS, WorkerError, type WorkerLimits } from "./worker.js";
import { reserve, settle } from "../runtime/budget.js";
import { concurrencyFor } from "../runtime/concurrency.js";
import { controlFor, combinedSignal } from "../runtime/control.js";
import { fault } from "../runtime/fault.js";
import { ResearchStore } from "../storage/research-store.js";
import { researchMathRegistry } from "../research/math-tools.js";
import { registerResearchRead } from "../research/read.js";

export const MathRequestSchema = obj({
  operation: oneOf(["handshake", "evaluate", "solve", "verify_solution", "identity", "finite_check"]),
  expression: opt(ExpressionSchema), rhs: opt(ExpressionSchema), variable: opt(str({ pattern: "^[A-Za-z][A-Za-z0-9_]{0,31}$" })),
  domain: opt(oneOf(["integer", "rational", "real", "complex"])), values: opt(arr(ExpressionSchema, { maxItems: 1000 })),
  range: opt(obj({ start: int({ minimum: -1000000, maximum: 1000000 }), end: int({ minimum: -1000000, maximum: 1000000 }) })),
  predicate: opt(JsonSchema), premises: opt(arr(JsonSchema, { maxItems: 16 })),
  parameters: opt(map(oneOf(["zero", "nonzero"]))),
});
export interface ToolScope {
  runId: string; taskId: string; problemId: string; branchId: string; assumptions: string[]; seed: number;
  allowedTools: string[]; signal?: AbortSignal;
  epochId?: string;
  validityGeneration?: number;
}
export interface ToolDefinition {
  id: string; version: string; description: string; inputSchema: object; outputSchema: object;
  domains: string[]; permissions: { network: boolean; files: string[] }; verificationMethod: "none" | "empirical" | "exact-check" | "formal";
  replay: "safe" | "never";
  execute: (args: any, scope: ToolScope) => Promise<any>;
}
export class ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>();
  register(tool: ToolDefinition) {
    if (!/^[a-z][a-z0-9_]*$/.test(tool.id) || this.tools.has(tool.id)) throw new Error("Invalid or duplicate tool registration");
    this.tools.set(tool.id, tool);
  }
  available() { return [...this.tools.values()].map(({ execute, ...metadata }) => metadata); }
  async execute(id: string, args: unknown, scope: ToolScope) {
    const tool = this.tools.get(id);
    if (!tool) throw new Error(`Unavailable tool: ${id}; literature and proof-assistant backends are not configured`);
    if (!scope.allowedTools.includes(id)) throw new Error(`Tool permission denied: ${id}`);
    const validator = compile(tool.inputSchema);
    if (!validator.check(args)) throw new Error(`Invalid ${id} arguments: ${JSON.stringify(validator.errors(args))}`);
    if ((args as any).branchId !== scope.branchId || (args as any).problemId !== scope.problemId) throw new Error("Cross-branch/problem tool input rejected");
    scope.signal?.throwIfAborted();
    const result = await tool.execute(args, scope);
    if (!compile(tool.outputSchema).check(result)) throw new Error("Invalid tool output schema");
    return result;
  }
  nativeTools(scope: ToolScope): AgentTool<any>[] {
    return scope.allowedTools.map(id => {
      const tool = this.tools.get(id);
      if (!tool) throw new Error(`Unavailable tool: ${id}`);
      return { name: tool.id, label: tool.id, description: tool.description, parameters: tool.inputSchema, replay: tool.replay,
        execute: async (_id, args, signal) => {
          const result = await this.execute(id, args, { ...scope, signal: signal && scope.signal ? AbortSignal.any([signal, scope.signal]) : signal ?? scope.signal });
          return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
        },
      };
    });
  }
}

export interface MathRegistryOptions { python?: string; limits?: Partial<WorkerLimits>; beforeExecution?: (scope: ToolScope, key: string) => string; afterExecution?: (id: string, succeeded: boolean) => void }
export function mathRegistry(store: RunStore | ResearchStore, options: MathRegistryOptions = {}): ToolRegistry {
  if (store instanceof ResearchStore) { const registry = researchMathRegistry(store, options); registerResearchRead(store, registry); return registry; }
  const registry = new ToolRegistry(), artifacts = new ArtifactStore(store.directory, store.sanitize);
  registry.register({
    id: "math_calculate", version: WORKER_VERSION, description: "受限精确数学计算；JSON AST，不接受代码。返回真实 evidenceId；不授予最终可信等级。",
    inputSchema: obj({ problemId: str(), branchId: str(), request: MathRequestSchema }), outputSchema: JsonSchema,
    domains: ["exact rational arithmetic", "univariate rational equations", "algebraic identities", "explicit finite predicates"],
    permissions: { network: false, files: [] }, verificationMethod: "exact-check", replay: "safe",
    async execute(args, scope) {
      const state = store.snapshot();
      if (state.branches) {
        const branch = state.branches.find((b: any) => b.id === scope.branchId), task = state.tasks.find((t: any) => t.id === scope.taskId);
        if (!branch || branch.validityStatus !== "current" || branch.problemId !== scope.problemId || scope.runId !== state.runId || !task || task.problemId !== scope.problemId || task.branchId !== scope.branchId || state.staleTaskIds?.includes(task.id) || digest([...branch.assumptions].sort()) !== digest([...scope.assumptions].sort()) || scope.allowedTools.some(id => !task.allowedTools.includes(id))) throw new Error("Invalid actual tool task/assumption scope");
      }
      return concurrencyFor(store).workers.use(async () => {
      const key = digest({ tool: "math_calculate", version: WORKER_VERSION, request: args.request, problemId: scope.problemId, branchId: scope.branchId, assumptions: scope.assumptions, permissions: [...scope.allowedTools].sort(), seed: scope.seed, limits: { ...DEFAULT_WORKER_LIMITS, ...options.limits } });
      const previous = store.snapshot().attempts?.find((a: any) => a.key === key && a.executionStatus === "succeeded");
      const previousEvidence = previous && store.snapshot().evidence?.find((e: any) => e.attemptId === previous.id && e.validityStatus === "current");
      if (previousEvidence) {
        const ref = store.snapshot().artifacts.find((r: any) => r.path === previousEvidence.artifactPath);
        if (!ref) throw new Error("Missing evidence artifact reference");
        artifacts.verify(ref);
        store.update("tool_cache_hit", { key, evidenceId: previousEvidence.id, taskId: scope.taskId }, () => {});
        return { evidenceId: previousEvidence.id, result: previousEvidence.result, reused: true };
      }
      const id = options.beforeExecution?.(scope, key) ?? `attempt-${randomUUID()}`;
      fault("before_tool_intent");
      scope = { ...scope, signal: combinedSignal(scope.signal, controlFor(store)?.attempt(scope.branchId, scope.taskId, id)) };
      const attempt = parseRecord("ExecutionAttempt", { schemaVersion: 1, id, runId: scope.runId, problemId: scope.problemId, branchId: scope.branchId, taskId: scope.taskId, kind: "math_tool", origin: "real_tool", key, executionStatus: "running", replay: "safe", parameters: args.request, startedAt: new Date().toISOString(), usageKnown: true, costUsd: 0, reservedCostUsd: 0 });
      const reservationId = reserve(store, scope.branchId, "math_tool", { toolExecutions: 1, timeMs: options.limits?.wallMs ?? DEFAULT_WORKER_LIMITS.wallMs, costUsd: 0 }, (s, reservation) => { s.attempts ??= []; s.attempts.push(attempt); s.attemptReservations ??= {}; s.attemptReservations[id] = reservation; const task = s.tasks?.find((t: any) => t.id === scope.taskId); task?.attemptIds.push(id); });
      const started = Date.now();
      fault("tool_intent");
      try {
        const execution = await runMath(args.request, { python: options.python, limits: options.limits, signal: scope.signal });
        const artifact = artifacts.put(cleanJson({ parameters: args.request, seed: scope.seed, ...execution }));
        fault("artifact_persisted");
        const evidence = parseRecord("Evidence", { schemaVersion: 1, id: `evidence-${randomUUID()}`, runId: scope.runId, problemId: scope.problemId, branchId: scope.branchId, attemptId: id, sourceTaskId: scope.taskId, tool: "math_calculate", toolVersion: WORKER_VERSION, artifactPath: artifact.path, sha256: artifact.sha256, parameters: args.request, result: execution.result, verificationMethod: "none", coverage: { problemVersion: store.snapshot().problems?.find((p: any) => p.id === scope.problemId)?.version ?? 1, domain: args.request.domain ?? "explicit_finite_or_algebraic", checkedObligations: [], missingObligations: ["independent_original_goal_check"], complete: false }, validityStatus: "current" });
        settle(store, reservationId, { timeMs: execution.durationMs }, "actual_worker", s => {
          Object.assign(s.attempts.find((a: any) => a.id === id), { executionStatus: "succeeded", output: execution.result, durationMs: execution.durationMs, finishedAt: new Date().toISOString() });
          s.evidence ??= []; s.artifacts ??= []; s.evidence.push(evidence); s.artifacts.push(artifact);
        });
        options.afterExecution?.(id, true);
        fault("tool_committed");
        return { evidenceId: evidence.id, result: execution.result, reused: false };
      } catch (error) {
        settle(store, reservationId, { timeMs: Math.min(Date.now() - started, options.limits?.wallMs ?? DEFAULT_WORKER_LIMITS.wallMs) }, "failed_worker_elapsed", s => {
          s.toolFailures ??= []; s.toolFailures.push({ attemptId: id, error: String(error), execution: error instanceof WorkerError ? error.execution : null });
          Object.assign(s.attempts.find((a: any) => a.id === id), { executionStatus: error instanceof WorkerError && error.reason === "timed_out" ? "timed_out" : scope.signal?.aborted ? "cancelled" : "failed", error: String(error), finishedAt: new Date().toISOString() });
        });
        options.afterExecution?.(id, false);
        throw new Error(store.sanitize(String(error)));
      }
      }, scope.signal);
    },
  });
  return registry;
}
