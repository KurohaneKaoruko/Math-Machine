import { ResearchStore } from "../storage/research-store.js";
import type { Driver } from "../agents/runner.js";
import { digest } from "../storage/store.js";
import { transitionResearchClock, waitResearchUntil, type ResearchTimerOptions } from "./clock.js";
import { assertResearchLifecycle } from "./lifecycle.js";
import { readAuthorization } from "./authorization.js";

export const PROVIDER_HEALTH_ID = "provider-health";
export interface ProviderHealth {
  runId: string; origin: Driver["origin"]; provider: string; model: string;
  status: "healthy" | "retrying" | "cooling" | "blocked";
  consecutiveFailures: number; attemptsInBatch: number; lastAttemptId: string | null;
  httpStatus: number | null; failureClass: "rate_limit" | "service" | "network" | "authentication" | "permission" | "configuration" | null;
  retryNotBefore: number; nextWakeAt: number | null;
}
export class ResearchProviderCooldownError extends Error {
  constructor(readonly health: ProviderHealth) { super(`Provider cooldown until ${new Date(health.nextWakeAt!).toISOString()}`); }
}
export class ResearchProviderPermanentError extends Error {
  constructor(readonly category: "authentication" | "permission" | "configuration", message: string) { super(message); }
}
export function permanentProviderError(error: unknown, status: number | null = null): ResearchProviderPermanentError | null {
  if (error instanceof ResearchProviderPermanentError) return error;
  if (status === 401 || /missing credential|invalid api.?key|authentication|unauthorized/i.test(String(error))) return new ResearchProviderPermanentError("authentication", String(error));
  if (status === 403 || /permission denied|forbidden/i.test(String(error))) return new ResearchProviderPermanentError("permission", String(error));
  if (status !== null && status >= 400 && status < 500 && ![408, 409, 429].includes(status) || /unknown configured.*model|invalid provider|credential environment name|origin mismatch|provider\/model.*mismatch|cannot guarantee|continuous live research requires|pricing.*expired|expired.*pric/i.test(String(error))) return new ResearchProviderPermanentError("configuration", String(error));
  return null;
}
export function researchProviderHealth(store: ResearchStore, driver?: Driver): ProviderHealth | null {
  const health = store.get<ProviderHealth>("scope_status", PROVIDER_HEALTH_ID)?.data ?? null;
  if (health && driver && (health.origin !== driver.origin || health.provider !== driver.model.provider || health.model !== driver.model.id)) throw new Error("Immutable research Provider/model/origin mismatch");
  return health;
}
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | null {
  if (!value || value.length > 256) return null;
  const text = value.trim(), at = /^\d+(?:\.\d+)?$/.test(text) ? now + Math.ceil(Number(text) * 1000) : Date.parse(text);
  return Number.isSafeInteger(at) && at >= now ? at : null;
}
/** 每次短重试也保存最早时间和批次计数；进程重启不能重新获得一个免费重试批次。 */
export function recordResearchProviderFailure(store: ResearchStore, driver: Driver, attemptId: string | null, httpStatus: number | null, retryAfter: number | null, retry: { maxAttempts: number; baseDelayMs: number }, now = Date.now()) {
  return store.transact("research_provider_failure", { attemptId, httpStatus, retryAfter }, tx => {
    const previous = researchProviderHealth(store, driver);
    if (previous?.status === "cooling" || previous?.status === "blocked") return previous;
    const attemptsInBatch = (previous?.attemptsInBatch ?? 0) + 1;
    const retryNotBefore = Math.max(retryAfter ?? 0, now + Math.min(10000, retry.baseDelayMs * 2 ** Math.min(attemptsInBatch - 1, 16)));
    const cooling = attemptsInBatch >= retry.maxAttempts || retryNotBefore - now > 10000;
    const consecutiveFailures = (previous?.consecutiveFailures ?? 0) + (cooling ? 1 : 0);
    if (![attemptsInBatch, consecutiveFailures, retryNotBefore].every(Number.isSafeInteger)) throw new Error("Provider retry identity/time capacity exhausted");
    const config = tx.get("configuration", "configuration")?.data.config;
    const jitter = parseInt(digest({ seed: config?.seed ?? 1, runId: tx.head.runId, consecutiveFailures }).slice(0, 8), 16) % 1001;
    const cooldown = readAuthorization(tx).policy.cooldown;
    const delay = Math.min(cooldown.maxMs, cooldown.baseMs * 2 ** Math.min(Math.max(0, consecutiveFailures - 1), 32) + jitter);
    const health: ProviderHealth = { runId: tx.head.runId, origin: driver.origin, provider: driver.model.provider, model: driver.model.id, status: cooling ? "cooling" : "retrying", attemptsInBatch, consecutiveFailures, lastAttemptId: attemptId, httpStatus, failureClass: httpStatus === 429 ? "rate_limit" : httpStatus !== null ? "service" : "network", retryNotBefore, nextWakeAt: cooling ? Math.max(now + delay, retryNotBefore) : null };
    tx.put("scope_status", PROVIDER_HEALTH_ID, health); return health;
  }).result;
}
export function recordResearchProviderSuccess(store: ResearchStore, driver: Driver, attemptId: string | null) {
  const health = researchProviderHealth(store, driver); if (!health || health.status === "cooling" || health.status === "blocked") return;
  store.transact("research_provider_recovered", { attemptId }, tx => tx.put("scope_status", PROVIDER_HEALTH_ID, { ...health, status: "healthy", consecutiveFailures: 0, attemptsInBatch: 0, lastAttemptId: attemptId, failureClass: null, retryNotBefore: 0, nextWakeAt: null }));
}
export async function checkResearchProviderDispatch(store: ResearchStore, driver: Driver, options: ResearchTimerOptions) {
  let health = researchProviderHealth(store, driver);
  if (health?.status === "blocked") throw new ResearchProviderPermanentError(health.failureClass as "authentication" | "permission" | "configuration", "Provider requires explicit same-source repair and resume");
  if (health?.status === "cooling") throw new ResearchProviderCooldownError(health);
  if (health?.status === "retrying") await waitResearchUntil(health.retryNotBefore, options);
  health = researchProviderHealth(store, driver);
  if (health?.status === "cooling") throw new ResearchProviderCooldownError(health);
  if (health?.status === "blocked") throw new ResearchProviderPermanentError(health.failureClass as "authentication" | "permission" | "configuration", "Provider requires explicit same-source repair and resume");
}
export function blockResearchProvider(store: ResearchStore, error: ResearchProviderPermanentError, driver?: Driver, httpStatus: number | null = null) {
  const previous = researchProviderHealth(store), config = store.get("configuration", "configuration")?.data.config?.provider;
  const identity = previous ?? (config?.mode === "live" ? { origin: "live" as const, provider: config.provider, model: config.model } : driver ? { origin: driver.origin, provider: driver.model.provider, model: driver.model.id } : { origin: "mock" as const, provider: "mock", model: "mock" });
  store.transact("research_provider_blocked", { category: error.category, httpStatus, error: error.message }, tx => tx.put("scope_status", PROVIDER_HEALTH_ID, { runId: tx.head.runId, ...identity, status: "blocked", consecutiveFailures: previous?.consecutiveFailures ?? 0, attemptsInBatch: previous?.attemptsInBatch ?? 0, lastAttemptId: previous?.lastAttemptId ?? null, httpStatus, failureClass: error.category, retryNotBefore: 0, nextWakeAt: null }));
}
/** 由全部并行角色清理完的引擎调用，冷却时没有活跃模型／角色／worker 令牌。 */
export function enterResearchProviderWait(store: ResearchStore, now = Date.now()) {
  const health = researchProviderHealth(store); if (health?.status !== "cooling") throw new Error("Missing durable Provider cooldown");
  if (!["created", "running"].includes(store.head().lifecycle)) return;
  store.transact("research_provider_cooldown", { nextWakeAt: health.nextWakeAt, consecutiveFailures: health.consecutiveFailures }, tx => {
    transitionResearchClock(tx, false, tx.head.currentEpochId, now); tx.head.lifecycle = "waiting_retry";
    tx.head.nextWakeAt = new Date(health.nextWakeAt!).toISOString(); tx.head.suspensionReason = "provider_cooldown"; tx.head.terminationReason = null; assertResearchLifecycle(tx.head);
  });
}
export function wakeResearchProvider(store: ResearchStore, now = Date.now()) {
  const health = researchProviderHealth(store); if (health?.status !== "cooling") return;
  if (now < health.nextWakeAt!) throw new ResearchProviderCooldownError(health);
  store.transact("research_provider_probe_ready", { consecutiveFailures: health.consecutiveFailures }, tx => {
    tx.put("scope_status", PROVIDER_HEALTH_ID, { ...health, status: "retrying", attemptsInBatch: 0, retryNotBefore: now, nextWakeAt: null });
    const epoch = tx.head.currentEpochId ? tx.get("epoch", tx.head.currentEpochId)?.data : null;
    if (epoch && !["completed", "interrupted"].includes(epoch.phase)) transitionResearchClock(tx, true, tx.head.currentEpochId, now);
  });
}
