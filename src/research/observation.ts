import type { ResearchSnapshot } from "../domain/research.js";
import type { ResearchStore } from "../storage/research-store.js";
import { researchSnapshot } from "./snapshot.js";
import { readAuthorization } from "./authorization.js";

export interface ResearchProgressEvent { schemaVersion: 2; type: "progress"; stateVersion: number; runId: string; observedAt: string; snapshot: ResearchSnapshot }
function immutable<T>(value: T): T { if (value && typeof value === "object") { Object.values(value).forEach(immutable); Object.freeze(value); } return value; }
export function observeResearch(store: ResearchStore, listener?: (event: Readonly<ResearchProgressEvent>) => void, schedule: (tick: () => void, ms: number) => () => void = (tick, ms) => { const timer = setInterval(tick, ms); timer.unref(); return () => clearInterval(timer); }) {
  const interval = store.readView(view => readAuthorization({ head: view.head(), get: view.get }).policy.progressIntervalMs);
  const emit = () => {
    if (!listener) return;
    const snapshot = researchSnapshot(store), event = immutable({ schemaVersion: 2 as const, type: "progress" as const, stateVersion: snapshot.stateVersion, runId: snapshot.runId, observedAt: new Date().toISOString(), snapshot });
    try { listener(event); } catch { /* 订阅错误不改变提交或研究生命周期。 */ }
  };
  emit(); const stop = schedule(emit, interval); return { emit, stop };
}
