import { randomUUID } from "node:crypto";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import type { Driver } from "../agents/runner.js";
import type { Task } from "../domain/schemas.js";
import { parseRecord } from "../domain/schemas.js";
import { RunStore, cleanJson, digest } from "../storage/store.js";
import { reserve, settle } from "./budget.js";
import { concurrencyFor } from "./concurrency.js";
import { errorStream } from "./error-stream.js";
import { requestBounds } from "./pricing.js";
import { providerUsage } from "./usage.js";
import { retryable, backoff } from "./retry.js";
import { abortable, combinedSignal, controlFor } from "./control.js";
import { fault } from "./fault.js";

/** 请求的薄治理边界，不选择工具、不续跑会话、不解析 Provider wire 协议。 */
export function governedDriver(store: RunStore, task: Task, driver: Driver): Driver {
  const single = governedOnce(store, task, driver);
  return { ...single, streamFn: async (model, context, request) => {
    const output = createAssistantMessageEventStream();
    void (async () => {
      const retry = store.snapshot().retry ?? { maxAttempts: 2, baseDelayMs: 50 };
      try {
        for (let attempt = 1; ; attempt++) {
          const priorIds = new Set(store.snapshot().attempts.map((a: any) => a.id));
          const stream = await single.streamFn(model, context, request), events = [];
          for await (const event of stream) events.push(event);
          const message = await stream.result();
          const record = store.snapshot().attempts.filter((a: any) => a.taskId === task.id && a.kind === "model" && !priorIds.has(a.id)).at(-1);
          if (message.stopReason === "error" && record && attempt < retry.maxAttempts && !request?.signal?.aborted && retryable(record.output?.httpStatus ?? null, message.errorMessage ?? "")) {
            store.update("model_request_retry", { taskId: task.id, attemptId: record.id, retry: attempt, reason: message.errorMessage ?? "transient" }, () => {});
            await backoff(attempt, retry.baseDelayMs, request?.signal); continue;
          }
          for (const event of events) output.push(event); output.end(message); break;
        }
      } catch (error) {
        const failure = errorStream(model, error, request?.signal?.aborted); for await (const event of failure) output.push(event); output.end(await failure.result());
      }
    })();
    return output;
  } };
}
function governedOnce(store: RunStore, task: Task, driver: Driver): Driver {
  return { ...driver, streamFn: async (model, context, request) => {
    const release = await concurrencyFor(store).models.acquire(request?.signal);
    let reservationId: string | undefined, attemptId: string | undefined;
    try {
      request?.signal?.throwIfAborted();
      const maxTokens = driver.requestPolicy?.maxOutputTokens ?? 2048, timeoutMs = driver.requestPolicy?.timeoutMs ?? 30000;
      const id = `model-${randomUUID()}`; attemptId = id;
      request = { ...request, signal: combinedSignal(request?.signal, controlFor(store)?.attempt(task.branchId, task.id, id), AbortSignal.timeout(timeoutMs)) };
      const state = store.snapshot(), hardCost = state.budget?.global.costUsd !== null || state.budget?.branch.costUsd !== null;
      if (driver.origin === "live" && hardCost && !driver.requestPolicy?.pricing) throw new Error("Cannot guarantee hard cost without attested complete pricing");
      const register = (inputUpper: number, costUpper: number | null, payloadBytes: number) => {
        if (reservationId) throw new Error("SDK attempted duplicate payload dispatch");
        reservationId = reserve(store, task.branchId, "model", { modelRequests: 1, tokens: inputUpper + maxTokens, timeMs: timeoutMs, ...(costUpper !== null ? { costUsd: costUpper } : {}) }, (state, reservation) => {
        state.attempts.push(parseRecord("ExecutionAttempt", { schemaVersion: 1, id, runId: task.runId, problemId: task.problemId, branchId: task.branchId, taskId: task.id, kind: "model", origin: driver.origin, key: digest({ model: model.id, context: cleanJson(context) }), executionStatus: "running", replay: "never", parameters: { provider: model.provider, model: model.id, inputUpper, payloadBytes, maxOutputTokens: maxTokens, maxRetries: 0 }, startedAt: new Date().toISOString(), usageKnown: false, costUsd: driver.origin === "mock" ? 0 : null, reservedCostUsd: costUpper }));
        state.attemptReservations ??= {}; state.attemptReservations[id] = reservation;
        state.tasks.find((t: any) => t.id === task.id).attemptIds.push(id);
        });
        fault("model_intent");
      };
      if (driver.origin === "mock") register(0, 0, Buffer.byteLength(JSON.stringify(context)));
      const started = Date.now(), output = createAssistantMessageEventStream();
      let rawUsage: unknown = null, httpStatus: number | null = null;
      void (async () => {
        let committed = false;
        const commit = (message: AssistantMessage) => {
          if (committed) return; committed = true;
          const success = !["error", "aborted"].includes(message.stopReason);
          const mock = driver.origin === "mock";
          const usage = success && !mock ? providerUsage(rawUsage, driver.requestPolicy?.pricing) : null;
          if (!reservationId) { store.update("request_rejected_before_http", { taskId: task.id, error: message.errorMessage ?? message.stopReason }, () => {}); return; }
          settle(store, reservationId, mock ? { tokens: 0, timeMs: Date.now() - started, costUsd: 0 } : { timeMs: Date.now() - started, ...(usage ? { tokens: usage.tokens, ...(usage.costEstimateUsd !== null ? { costUsd: usage.costEstimateUsd } : {}) } : {}) }, mock ? "mock_simulation_no_provider_billing" : usage?.tokenSource ?? "unknown_provider_usage", state => {
            const attempt = state.attempts.find((a: any) => a.id === id);
            Object.assign(attempt, { executionStatus: message.stopReason === "aborted" ? "cancelled" : success ? "succeeded" : "failed", finishedAt: new Date().toISOString(), durationMs: Date.now() - started, usageKnown: mock || !!usage, costUsd: mock ? 0 : null, output: cleanJson({ httpStatus, stopReason: message.stopReason, content: message.content.filter(b => b.type !== "thinking"), usage: mock ? { tokens: 0, costUsd: 0, source: "mock" } : usage, sdkUsage: message.usage }), ...(message.errorMessage ? { error: message.errorMessage } : {}) });
          }, mock ? [] : usage ? usage.costEstimateUsd === null ? ["costUsd"] : [] : ["tokens", "costUsd"]);
        };
        try {
          const stream = await driver.streamFn(model, context, { ...request, maxTokens, timeoutMs, maxRetries: 0, onPayload: driver.origin === "live" ? payload => {
            const bound = requestBounds(payload, model, maxTokens, driver.requestPolicy?.pricing); register(bound.inputUpper, bound.costUpper, bound.payloadBytes);
          } : undefined, onResponse: response => { httpStatus = response.status; }, onProviderStreamEvent: event => {
            const value = event as any; if (["response.completed", "response.incomplete"].includes(value?.type)) rawUsage = value.response?.usage ?? null;
          } });
          for await (const event of abortable(stream, request.signal)) { if (event.type === "done") commit(event.message); else if (event.type === "error") commit(event.error); output.push(event); }
          const message = await stream.result(); commit(message); output.end(message);
        } catch (error) {
          const failure = errorStream(model, error, request?.signal?.aborted); const message = await failure.result(); commit(message);
          for await (const event of failure) output.push(event); output.end(message);
        } finally { release(); }
      })();
      return output;
    } catch (error) {
      if (reservationId && attemptId) settle(store, reservationId, null, "request_start_unknown");
      release(); return errorStream(model, error, request?.signal?.aborted);
    }
  } };
}
