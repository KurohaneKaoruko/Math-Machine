import { randomUUID } from "node:crypto";
import { obj, str } from "@earendil-works/pi-schema";
import { JsonSchema, parseRecord } from "../domain/schemas.js";
import { ArtifactStore } from "../storage/artifacts.js";
import { ResearchStore, type ResearchTransaction } from "../storage/research-store.js";
import { ResearchPersistenceError } from "../storage/research-capacity.js";
import { domainMetadataId } from "../storage/domain-repository.js";
import { digest, cleanJson } from "../storage/store.js";
import { MathRequestSchema, ToolRegistry, type MathRegistryOptions, type ToolScope } from "../tools/registry.js";
import { DEFAULT_WORKER_LIMITS, runMath, WorkerError, WORKER_VERSION } from "../tools/worker.js";
import { reserveResearch, settleResearch } from "./budget.js";
import { researchConcurrency } from "./concurrency.js";
import { putResearchArtifact } from "./artifacts.js";
import { fault } from "../runtime/fault.js";
import { assertResearchValidity, researchRecordCurrent } from "./validity.js";

type ToolView = Pick<ResearchTransaction, "head" | "get">;
function requireToolScope(view: ToolView, scope: ToolScope) {
  assertResearchValidity(view, scope.validityGeneration);
  const branch = view.get("branch", scope.branchId)?.data, task = view.get("task", scope.taskId)?.data, problem = view.get("problem", scope.problemId)?.data;
  const stale = view.get("scope_status", domainMetadataId("staleTask", scope.taskId))?.data.value === true;
  const permissions = view.get("configuration", "configuration")?.data.config?.permissions?.[task?.role] ?? ["math_calculate", "research_read"];
  if (!["created", "running"].includes(view.head.lifecycle) || !branch || branch.validityStatus !== "current" || branch.problemId !== scope.problemId || scope.runId !== view.head.runId || !task || task.runId !== scope.runId || task.problemId !== scope.problemId || task.branchId !== scope.branchId || task.inputVersion !== problem?.version || stale || digest([...branch.assumptions].sort()) !== digest([...scope.assumptions].sort()) || scope.allowedTools.some(id => !task.allowedTools.includes(id) || !permissions.includes(id))) throw new Error("Invalid actual research tool task/assumption scope");
  const epochId = scope.epochId ?? view.head.currentEpochId;
  const epoch = epochId ? view.get("epoch", epochId)?.data : null;
  if (!epoch || epoch.branchId !== branch.id || epoch.runId !== scope.runId || ["completed", "interrupted"].includes(epoch.phase)) throw new Error("Invalid research tool epoch scope");
  return { branch, task, problem, epochId: epochId!, validityGeneration: view.head.validityGeneration };
}
export function researchMathRegistry(store: ResearchStore, options: MathRegistryOptions = {}) {
  const registry = new ToolRegistry(), artifacts = new ArtifactStore(store.directory, store.sanitize);
  registry.register({
    id: "math_calculate", version: WORKER_VERSION, description: "受限精确数学计算；JSON AST，不接受代码。返回真实 evidenceId；不授予最终可信等级。",
    inputSchema: obj({ problemId: str(), branchId: str(), request: MathRequestSchema }), outputSchema: JsonSchema,
    domains: ["exact rational arithmetic", "univariate rational equations", "algebraic identities", "explicit finite predicates"],
    permissions: { network: false, files: [] }, verificationMethod: "exact-check", replay: "safe",
    async execute(args, scope) {
      scope.signal?.throwIfAborted();
      return researchConcurrency(store).workers.use(async () => {
        const context = store.readView(view => requireToolScope({ head: view.head(), get: view.get }, scope));
        const key = digest({ tool: "math_calculate", version: WORKER_VERSION, request: args.request, problemId: scope.problemId, branchId: scope.branchId, assumptions: scope.assumptions, permissions: [...scope.allowedTools].sort(), seed: scope.seed, limits: { ...DEFAULT_WORKER_LIMITS, ...options.limits } });
        const cached = store.readView(view => {
          const cache = view.get("cache", key)?.data; if (!cache) return null;
          const evidence = view.get("evidence", cache.evidenceId)?.data, attempt = view.get("attempt", cache.attemptId)?.data;
          if (!evidence) throw new Error("Missing research cached evidence reference");
          if (evidence.validityStatus !== "current") return null;
          if (!attempt || attempt.executionStatus !== "succeeded" || attempt.origin !== "real_tool" || attempt.key !== key || evidence.attemptId !== attempt.id || evidence.sourceTaskId !== attempt.taskId || evidence.problemId !== scope.problemId || evidence.branchId !== scope.branchId || evidence.runId !== scope.runId || evidence.toolVersion !== WORKER_VERSION || digest(evidence.parameters) !== digest(args.request) || digest(attempt.parameters) !== digest(args.request)) throw new Error("Research tool cache integrity/scope mismatch");
          const ref = view.get("artifact", `artifact-${evidence.sha256}`)?.data;
          if (!ref || ref.path !== evidence.artifactPath || ref.sha256 !== evidence.sha256 || digest(artifacts.verify(ref).result) !== digest(evidence.result)) throw new Error("Invalid research cached evidence artifact");
          return evidence;
        });
        if (cached) {
          store.transact("tool_cache_hit", { key, evidenceId: cached.id, taskId: scope.taskId }, tx => { requireToolScope(tx, scope); });
          return { evidenceId: cached.id, result: cached.result, reused: true };
        }
        store.assertDispatchCapacity();
        const id = options.beforeExecution?.(scope, key) ?? `attempt-${randomUUID()}`;
        const attempt = parseRecord("ExecutionAttempt", { schemaVersion: 1, id, runId: scope.runId, problemId: scope.problemId, branchId: scope.branchId, taskId: scope.taskId, kind: "math_tool", origin: "real_tool", key, executionStatus: "running", replay: "safe", parameters: args.request, startedAt: new Date().toISOString(), usageKnown: true, costUsd: 0, reservedCostUsd: 0 });
        fault("before_tool_intent");
        const reservationId = reserveResearch(store, { branchId: scope.branchId, epochId: context.epochId, kind: "math_tool", demand: { toolExecutions: 1, timeMs: options.limits?.wallMs ?? DEFAULT_WORKER_LIMITS.wallMs, costUsd: 0 } }, (tx, reservationId) => {
          const current = requireToolScope(tx, scope);
          tx.put("attempt", id, attempt, 0);
          tx.put("task", current.task.id, { ...current.task, attemptIds: [...current.task.attemptIds, id] });
          tx.put("scope_status", `attempt-${digest(id)}`, { runId: scope.runId, attemptId: id, reservationId, epochId: context.epochId });
        });
        const started = Date.now(); fault("tool_intent");
        try {
          scope.signal?.throwIfAborted(); store.assertDispatchCapacity();
          const execution = await runMath(args.request, { python: options.python, limits: options.limits, signal: scope.signal });
          const artifact = putResearchArtifact(store, cleanJson({ parameters: args.request, seed: scope.seed, ...execution })); fault("artifact_persisted");
          const evidence = parseRecord("Evidence", { schemaVersion: 1, id: `evidence-${randomUUID()}`, runId: scope.runId, problemId: scope.problemId, branchId: scope.branchId, attemptId: id, sourceTaskId: scope.taskId, tool: "math_calculate", toolVersion: WORKER_VERSION, artifactPath: artifact.path, sha256: artifact.sha256, parameters: args.request, result: execution.result, verificationMethod: "none", coverage: { problemVersion: context.problem.version, domain: args.request.domain ?? "explicit_finite_or_algebraic", checkedObligations: [], missingObligations: ["independent_original_goal_check"], complete: false }, validityStatus: "current" });
          settleResearch(store, reservationId, { timeMs: execution.durationMs }, "actual_worker", tx => {
            // 屏障之后才返回的外部结果仍保留，但不进入当前证据或缓存。
            const currentInput = tx.head.validityGeneration === context.validityGeneration && researchRecordCurrent(tx, "task", scope.taskId);
            const current = tx.get("attempt", id)!;
            tx.put("attempt", id, { ...current.data, executionStatus: "succeeded", output: execution.result, durationMs: execution.durationMs, finishedAt: new Date().toISOString() }, current.revision);
            tx.put("evidence", evidence.id, currentInput ? evidence : { ...evidence, validityStatus: "stale" }, 0);
            const saved = tx.get("artifact", `artifact-${artifact.sha256}`);
            tx.put("artifact", `artifact-${artifact.sha256}`, artifact, saved?.revision ?? 0);
            if (currentInput) { const cache = tx.get("cache", key); tx.put("cache", key, { key, attemptId: id, evidenceId: evidence.id }, cache?.revision ?? 0); }
            tx.link("evidence", evidence.id, "depends_on", "task", scope.taskId);
            tx.link("task", scope.taskId, "produced_evidence", "evidence", evidence.id);
            tx.link("epoch", context.epochId, "produced_evidence", "evidence", evidence.id);
          });
          options.afterExecution?.(id, true); fault("tool_committed");
          return { evidenceId: evidence.id, result: execution.result, reused: false };
        } catch (error) {
          if (error instanceof ResearchPersistenceError) throw error;
          settleResearch(store, reservationId, { timeMs: Date.now() - started }, "failed_worker_elapsed", tx => {
            const current = tx.get("attempt", id)!;
            tx.put("attempt", id, { ...current.data, executionStatus: error instanceof WorkerError && error.reason === "timed_out" ? "timed_out" : scope.signal?.aborted ? "cancelled" : "failed", error: String(error), finishedAt: new Date().toISOString() }, current.revision);
          });
          options.afterExecution?.(id, false); throw new Error(store.sanitize(String(error)));
        }
      }, scope.signal);
    },
  });
  return registry;
}
