import { Semaphore } from "./semaphore.js";
import type { RunStore } from "../storage/store.js";
const contexts = new WeakMap<RunStore, { roles: Semaphore; models: Semaphore; workers: Semaphore }>();
export function concurrencyFor(store: RunStore) {
  let runtime = contexts.get(store);
  if (!runtime) {
    const config = store.snapshot().concurrency ?? { roles: 4, models: 2 };
    runtime = { roles: new Semaphore(config.roles), models: new Semaphore(config.models), workers: new Semaphore(config.workers ?? 2) }; contexts.set(store, runtime);
  }
  return runtime;
}
export async function settleConcurrent<T>(jobs: Promise<T>[]): Promise<T[]> {
  const results = await Promise.allSettled(jobs);
  const failure = results.find(r => r.status === "rejected");
  if (failure?.status === "rejected") throw failure.reason;
  return results.map(r => (r as PromiseFulfilledResult<T>).value);
}
