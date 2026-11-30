import type { Driver } from "../agents/runner.js";
import { ResearchStore } from "../storage/research-store.js";
import { researchProviderHealth, PROVIDER_HEALTH_ID } from "./provider-health.js";
import { readAuthorization } from "./authorization.js";
import { validateResearchSpend } from "./spend.js";
import { transitionResearchClock } from "./clock.js";
import { assertResearchLifecycle } from "./lifecycle.js";

/** 内部显式恢复边界；生产入口仍须先取得写锁、完整审计并检查封存版本。 */
export function resumeResearchAfterProviderFix(store: ResearchStore, driver: Driver, now = Date.now()) {
  const head = store.head(), health = researchProviderHealth(store, driver);
  if (head.lifecycle !== "awaiting_input" || health?.status !== "blocked") throw new Error("Provider repair requires an explicitly inactive blocked run");
  validateResearchSpend(store.readView(view => readAuthorization({ head: view.head(), get: view.get }).policy), driver);
  return store.transact("research_provider_explicit_resume", { provider: health.provider, model: health.model, origin: health.origin }, tx => {
    if (tx.head.lifecycle !== "awaiting_input") throw new Error("Research control changed before Provider resume");
    tx.put("scope_status", PROVIDER_HEALTH_ID, { ...health, status: "retrying", attemptsInBatch: 0, retryNotBefore: now, nextWakeAt: null });
    tx.head.lifecycle = "running"; tx.head.suspensionReason = null; tx.head.terminationReason = null; tx.head.nextWakeAt = null;
    transitionResearchClock(tx, true, tx.head.currentEpochId, now); assertResearchLifecycle(tx.head);
  }, { expectedStateVersion: head.stateVersion }).head;
}
