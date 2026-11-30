import type { ResearchStore } from "../storage/research-store.js";
import { Semaphore } from "../runtime/semaphore.js";
const contexts = new WeakMap<ResearchStore, { roles: Semaphore; models: Semaphore; workers: Semaphore }>();
export function researchConcurrency(store: ResearchStore) {
  let context = contexts.get(store);
  if (!context) {
    const config = store.get("configuration", "configuration")?.data.config?.concurrency ?? { roles: 4, models: 2, workers: 2 };
    context = { roles: new Semaphore(config.roles), models: new Semaphore(config.models), workers: new Semaphore(config.workers ?? 2) };
    contexts.set(store, context);
  }
  return context;
}
