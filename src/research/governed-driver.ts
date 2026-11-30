import { randomUUID } from "node:crypto";
import { createAssistantMessageEventStream, type AssistantMessage, type AssistantMessageEvent, type Model, type SimpleStreamOptions } from "@earendil-works/pi-ai";
import type { Driver } from "../agents/runner.js";
import { parseRecord, type Task } from "../domain/schemas.js";
import { cleanJson, digest } from "../storage/store.js";
import type { ResearchStore } from "../storage/research-store.js";
import { domainMetadataId } from "../storage/domain-repository.js";
import { abortable, combinedSignal } from "../runtime/control.js";
import { errorStream } from "../runtime/error-stream.js";
import { fault } from "../runtime/fault.js";
import { providerUsage } from "../runtime/usage.js";
import { retryable } from "../runtime/retry.js";
import { blockResearchProvider, checkResearchProviderDispatch, parseRetryAfter, permanentProviderError, recordResearchProviderFailure, recordResearchProviderSuccess, researchProviderHealth, ResearchProviderCooldownError, ResearchProviderPermanentError } from "./provider-health.js";
import type { ResearchTimerOptions } from "./clock.js";
import { readAuthorization } from "./authorization.js";
import { reserveResearch, settleResearch } from "./budget.js";
import { researchConcurrency } from "./concurrency.js";
import { researchAbortable } from "./lifetime.js";
import { researchRequestBounds, validateResearchSpend } from "./spend.js";
import { requireResearchTask } from "./task-identity.js";
import { ResearchContextCapacityError, researchContextByteLimit } from "./context.js";

export interface ResearchDriverState { error?: unknown; lastAttemptId?: string; httpStatus: number | null; requestsDispatched: number }
/** 只治理一次 Pi 请求的传输边界；不自行选择、执行或续跑模型工具循环。 */
export function governedResearchDriver(store: ResearchStore, task: Task, driver: Driver, validityGeneration = store.head().validityGeneration, timing: ResearchTimerOptions = {}) {
  const state: ResearchDriverState = { httpStatus: null, requestsDispatched: 0 };
  const once = async (model: Model<any>, context: Parameters<Driver["streamFn"]>[1], request?: SimpleStreamOptions) => {
    const timeoutMs = driver.requestPolicy?.timeoutMs ?? 30000, maxTokens = driver.requestPolicy?.maxOutputTokens ?? 2048;
    const signal = combinedSignal(request?.signal, AbortSignal.timeout(timeoutMs));
    const release = await researchConcurrency(store).models.acquire(signal);
    const id = `model-${randomUUID()}`, started = Date.now(); let reservationId: string | undefined, closed = false;
    let rawUsage: unknown = null, httpStatus: number | null = null, retryAfter: number | null = null;
    const events: AssistantMessageEvent[] = [];
    try {
      signal?.throwIfAborted(); store.assertDispatchCapacity();
      const policy = store.readView(view => { requireResearchTask({ head: view.head(), get: view.get }, task, validityGeneration); return readAuthorization({ head: view.head(), get: view.get }).policy; });
      validateResearchSpend(policy, driver);
      const register = (payload: unknown) => {
        try {
        signal?.throwIfAborted(); if (closed || reservationId) throw new Error("Duplicate or late research payload dispatch");
        const health = researchProviderHealth(store, driver); if (health?.status === "cooling") throw new ResearchProviderCooldownError(health);
        if (health?.status === "blocked") throw new ResearchProviderPermanentError("configuration", "Provider is blocked pending explicit repair");
        const bytes = Buffer.byteLength(JSON.stringify(payload), "utf8"), limit = researchContextByteLimit(policy.context.maxBytes, driver);
        if (bytes > limit) throw new ResearchContextCapacityError("Complete Pi request including system prompt, tool schemas and accumulated messages exceeds context capacity", state.requestsDispatched === 0, bytes, limit);
        const bound = researchRequestBounds(policy, driver, payload); store.assertDispatchCapacity();
        reservationId = reserveResearch(store, { branchId: task.branchId, epochId: store.head().currentEpochId!, kind: "model", demand: { modelRequests: 1, tokens: bound.inputUpper + maxTokens, timeMs: timeoutMs, ...(bound.costUpper === null ? {} : { costUsd: bound.costUpper }) } }, (tx, reservation) => {
          const current = requireResearchTask(tx, task, validityGeneration);
          tx.put("attempt", id, parseRecord("ExecutionAttempt", { schemaVersion: 1, id, runId: task.runId, problemId: task.problemId, branchId: task.branchId, taskId: task.id, kind: "model", origin: driver.origin, key: digest({ model: model.id, context: cleanJson(context) }), executionStatus: "running", replay: "never", parameters: { provider: model.provider, model: model.id, inputUpper: bound.inputUpper, payloadBytes: bound.payloadBytes, maxOutputTokens: maxTokens, maxRetries: 0 }, startedAt: new Date(started).toISOString(), usageKnown: false, costUsd: driver.origin === "mock" ? 0 : null, reservedCostUsd: bound.costUpper }), 0);
          tx.put("task", task.id, { ...current.task.data, attemptIds: [...current.task.data.attemptIds, id] }, current.task.revision);
          tx.put("scope_status", domainMetadataId("attemptReservation", id), { runId: task.runId, attemptId: id, epochId: current.binding.epochId, reservationId: reservation }, 0);
        });
        state.lastAttemptId = id; state.requestsDispatched++; fault("model_intent");
        } catch (error) { state.error = error; throw error; }
      };
      if (driver.origin === "mock") register(cleanJson(context));
      let message: AssistantMessage;
      try {
        const stream = await researchAbortable(Promise.resolve(driver.streamFn(model, context, { ...request, signal, maxTokens, timeoutMs, maxRetries: 0,
          onPayload: driver.origin === "live" ? payload => { register(payload); } : undefined,
          onResponse: response => { httpStatus = response.status; retryAfter = parseRetryAfter(Object.entries(response.headers).find(([name]) => name.toLowerCase() === "retry-after")?.[1], timing.now?.() ?? Date.now()); },
          onProviderStreamEvent: event => { const value = event as any; if (["response.completed", "response.incomplete"].includes(value?.type)) rawUsage = value.response?.usage ?? null; },
        })), signal);
        for await (const event of abortable(stream, signal)) events.push(event);
        message = await researchAbortable(stream.result(), signal);
      } catch (error) {
        state.error = error; const failure = errorStream(model, error, signal?.aborted); message = await failure.result();
        events.length = 0; for await (const event of failure) events.push(event);
      }
      closed = true;
      const success = !["error", "aborted"].includes(message.stopReason), mock = driver.origin === "mock";
      const usage = success && !mock ? providerUsage(rawUsage, policy.pricing ?? undefined) : null;
      if (reservationId) settleResearch(store, reservationId, { timeMs: Date.now() - started, ...(mock ? { tokens: 0, costUsd: 0 } : usage ? { tokens: usage.tokens, ...(usage.costEstimateUsd === null ? {} : { costUsd: usage.costEstimateUsd }) } : {}) }, mock ? "mock_simulation_no_provider_billing" : usage?.tokenSource ?? "unknown_provider_usage", tx => {
        const attempt = tx.get("attempt", id)!;
        tx.put("attempt", id, { ...attempt.data, executionStatus: message.stopReason === "aborted" ? "cancelled" : success ? "succeeded" : "failed", finishedAt: new Date().toISOString(), durationMs: Date.now() - started, usageKnown: mock || !!usage, costUsd: mock ? 0 : null, output: cleanJson({ httpStatus, stopReason: message.stopReason, content: message.content.filter(block => block.type !== "thinking"), usage: mock ? { tokens: 0, costUsd: 0, source: "mock" } : usage }), ...(message.errorMessage ? { error: message.errorMessage } : {}) }, attempt.revision);
      }, mock ? [] : usage ? usage.costEstimateUsd === null ? ["costUsd"] : [] : ["tokens", "costUsd"]);
      else store.transact("request_rejected_before_http", { taskId: task.id, reason: message.errorMessage ?? message.stopReason }, () => {});
      state.httpStatus = httpStatus;
      if (success) state.error = undefined;
      return { message, events, dispatched: !!reservationId, httpStatus, retryAfter, timedOut: signal?.aborted && !request?.signal?.aborted && signal.reason?.name === "TimeoutError" };
    } finally { closed = true; release(); }
  };
  const governed: Driver = { ...driver, streamFn: async (model, context, request) => {
    const output = createAssistantMessageEventStream();
    void (async () => {
      try {
        const retry = store.get("configuration", "configuration")?.data.config?.retry ?? { maxAttempts: 2, baseDelayMs: 50 };
        if (!Number.isSafeInteger(retry.maxAttempts) || retry.maxAttempts < 1 || retry.maxAttempts > 5 || !Number.isSafeInteger(retry.baseDelayMs) || retry.baseDelayMs < 0 || retry.baseDelayMs > 10000) throw new Error("Invalid research finite retry policy");
        for (;;) {
          await checkResearchProviderDispatch(store, driver, { ...timing, signal: request?.signal });
          const result = await once(model, context, request);
          const permanent = result.message.stopReason === "error" ? permanentProviderError(result.message.errorMessage, result.httpStatus) : null;
          if (permanent) { blockResearchProvider(store, permanent, driver, result.httpStatus); throw permanent; }
          if (result.dispatched && !request?.signal?.aborted && (result.timedOut || result.message.stopReason === "error" && retryable(result.httpStatus, result.message.errorMessage ?? ""))) {
            const health = recordResearchProviderFailure(store, driver, state.lastAttemptId ?? null, result.httpStatus, result.retryAfter, retry, timing.now?.() ?? Date.now());
            if (health.status === "cooling") throw new ResearchProviderCooldownError(health);
            continue;
          }
          if (!["error", "aborted"].includes(result.message.stopReason)) recordResearchProviderSuccess(store, driver, state.lastAttemptId ?? null);
          for (const event of result.events) output.push(event); output.end(result.message); return;
        }
      } catch (error) {
        state.error = error; const failure = errorStream(model, error, request?.signal?.aborted);
        for await (const event of failure) output.push(event); output.end(await failure.result());
      }
    })();
    return output;
  } };
  return { driver: governed, state };
}
