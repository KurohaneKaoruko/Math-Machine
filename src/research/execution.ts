import { randomUUID } from "node:crypto";
import { runRoleTask, projectContext, type PublicContext } from "../agents/roles.js";
import type { Driver } from "../agents/runner.js";
import type { Task } from "../domain/schemas.js";
import { ResearchStore } from "../storage/research-store.js";
import { domainMetadataId } from "../storage/domain-repository.js";
import { digest } from "../storage/store.js";
import { mathRegistry } from "../tools/registry.js";
import { combinedSignal } from "../runtime/control.js";
import { readAuthorization } from "./authorization.js";
import { checkResearchTime, researchTimeSignal } from "./clock.js";
import { researchConcurrency } from "./concurrency.js";
import { governedResearchDriver } from "./governed-driver.js";
import { requireResearchTask } from "./task-identity.js";
import { buildResearchContext, ResearchContextCapacityError } from "./context.js";
import { createResearchContinuation, effectiveResearchTask, recordResearchContextBlocker } from "./continuation.js";
import type { ResearchTimerOptions } from "./clock.js";
import { blockResearchProvider, permanentProviderError, ResearchProviderCooldownError, ResearchProviderPermanentError } from "./provider-health.js";
import { validateResearchSpend } from "./spend.js";

export interface ResearchTaskOptions extends ResearchTimerOptions {
  context?: PublicContext;
  driverFactory: (task: Task, context: ReturnType<typeof projectContext>) => Driver;
  signal?: AbortSignal;
  planSchema?: object;
  omitOptionalHistory?: boolean;
}
export async function executeResearchTask(store: ResearchStore, task: Task, options: ResearchTaskOptions, submit: (payload: any, submittingTask: Task) => unknown | Promise<unknown>) {
  let current = effectiveResearchTask(store, task), first = current.id === task.id;
  let omitOptionalHistory = options.omitOptionalHistory ?? false;
  for (;;) {
    const effectiveOptions = { ...(first ? options : { ...options, context: undefined }), omitOptionalHistory };
    try { return await executeResearchTaskOnce(store, current, effectiveOptions, submit); }
    catch (error) {
      if (!(error instanceof ResearchContextCapacityError)) throw error;
      // 首个实际 payload 尚未派发时，先移出可选历史以量出真正的最小输入，不能为清理摘要要求扩额。
      if (error.minimal && !effectiveOptions.context && !omitOptionalHistory) { omitOptionalHistory = true; continue; }
      if (error.minimal) { recordResearchContextBlocker(store, current, error); throw error; }
      options.signal?.throwIfAborted();
      try { current = createResearchContinuation(store, current, error); }
      catch (failure) { if (failure instanceof ResearchContextCapacityError) recordResearchContextBlocker(store, current, failure); throw failure; }
      first = false;
    }
  }
}
async function executeResearchTaskOnce(store: ResearchStore, task: Task, options: ResearchTaskOptions, submit: (payload: any, submittingTask: Task) => unknown | Promise<unknown>) {
  options.signal?.throwIfAborted();
  return researchConcurrency(store).roles.use(async () => {
    const current = store.readView(view => { const context = { head: view.head(), get: view.get }; const identity = requireResearchTask(context, task); checkResearchTime(context, identity.binding.epochId); return { ...identity, policy: readAuthorization(context).policy, validityGeneration: context.head.validityGeneration }; });
    if (current.task.data.executionStatus === "succeeded") return;
    const supplied = options.context ?? buildResearchContext(store, task, { omitOptionalHistory: options.omitOptionalHistory });
    if (digest(supplied.problem) !== digest(current.problem) || digest(supplied.branch) !== digest(current.branch) || supplied.task.id !== task.id) throw new Error("Research role context identity mismatch");
    let context = { ...supplied, task: current.task.data };
    let driver: Driver;
    try { driver = options.driverFactory(task, projectContext(context)); validateResearchSpend(current.policy, driver); }
    catch (error) { const permanent = permanentProviderError(error); if (!permanent) throw error; blockResearchProvider(store, permanent); throw permanent; }
    if (!options.context) context = buildResearchContext(store, task, { driver, omitOptionalHistory: options.omitOptionalHistory });
    const governed = governedResearchDriver(store, task, driver, current.validityGeneration, options), sessionId = `session-${randomUUID()}`, sessionKey = domainMetadataId("roleSession", sessionId);
    const session = { id: sessionKey, sessionId, runId: task.runId, problemId: task.problemId, branchId: task.branchId, epochId: current.binding.epochId, taskId: task.id, role: task.role, origin: driver.origin, provider: driver.model.provider, model: driver.model.id, inputDigest: digest(projectContext(context)), status: "running" };
    store.transact("role_started", { taskId: task.id, sessionId, role: task.role, origin: driver.origin }, tx => {
      const latest = requireResearchTask(tx, task, current.validityGeneration); tx.put("task", task.id, { ...latest.task.data, executionStatus: "running" }, latest.task.revision); tx.put("scope_status", sessionKey, session, 0);
    });
    const timer = store.readView(view => researchTimeSignal({ head: view.head(), get: view.get }, current.binding.epochId));
    const signal = combinedSignal(options.signal, timer.signal);
    try {
      const result = await runRoleTask({ context, driver: governed.driver, signal, maxTurns: current.policy.epoch.maxRoleTurns, maxOutputRepairs: current.policy.epoch.maxOutputRepairs, cleanupTimeoutMs: current.policy.cleanupTimeoutMs,
        planSchema: options.planSchema,
        beforeRequest: () => store.readView(view => { const context = { head: view.head(), get: view.get }; requireResearchTask(context, task, current.validityGeneration); checkResearchTime(context, current.binding.epochId); }),
        tools: mathRegistry(store).nativeTools({ runId: task.runId, problemId: task.problemId, branchId: task.branchId, taskId: task.id, epochId: current.binding.epochId, assumptions: current.branch.assumptions, seed: store.get("configuration", "configuration")?.data.config?.seed ?? 1, allowedTools: task.allowedTools, signal, validityGeneration: current.validityGeneration }),
        submit: async payload => {
          signal?.throwIfAborted(); store.readView(view => requireResearchTask({ head: view.head(), get: view.get }, task, current.validityGeneration));
          try { return await submit(payload, task); }
          catch (error) { store.transact("role_submission_rejected", { taskId: task.id, error: String(error) }, () => {}); throw error; }
        },
        onEvent: event => { if (["agent_start", "agent_end", "turn_start", "turn_end", "tool_execution_start", "tool_execution_end"].includes(event.type)) store.transact("pi_lifecycle", { taskId: task.id, sessionId, event: event.type }, () => {}); },
      });
      store.transact("role_completed", { taskId: task.id, sessionId, instanceId: result.instanceId, turns: result.turns }, tx => {
        const latest = tx.get("task", task.id)!; tx.put("task", task.id, { ...latest.data, executionStatus: "succeeded" }, latest.revision);
        tx.put("scope_status", sessionKey, { ...session, status: "succeeded", instanceId: result.instanceId, turns: result.turns, outputRepairs: result.outputRepairs });
      });
      const { transcript: _privateSession, ...publicResult } = result;
      return publicResult;
    } catch (error) {
      const cause = signal?.aborted ? signal.reason : governed.state.error ?? error;
      store.transact("role_failed", { taskId: task.id, sessionId, error: String(cause) }, tx => {
        const latest = tx.get("task", task.id)!; tx.put("task", task.id, { ...latest.data, executionStatus: signal?.aborted ? "cancelled" : "failed", taskOutcome: latest.data.outputIds.length ? latest.data.taskOutcome : "unresolved" }, latest.revision);
        tx.put("scope_status", sessionKey, { ...session, status: signal?.aborted ? "cancelled" : "failed", error: String(cause) });
        if (cause instanceof ResearchProviderCooldownError || cause instanceof ResearchProviderPermanentError) tx.put("scope_status", domainMetadataId("providerTaskRetry", task.id), { runId: task.runId, taskId: task.id, epochId: current.binding.epochId, retry: true });
      });
      throw cause;
    } finally { timer.dispose(); }
  }, options.signal);
}
