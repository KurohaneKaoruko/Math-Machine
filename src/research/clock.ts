import { setTimeout as delay } from "node:timers/promises";
import { activeTime } from "../runtime/clock.js";
import { digest } from "../storage/store.js";
import type { ResearchStore, ResearchTransaction } from "../storage/research-store.js";
import { readAuthorization } from "./authorization.js";
import { researchAbortable } from "./lifetime.js";

interface ActiveClock { activeMs: number; runningSince: number | null }
type ClockReader = Pick<ResearchTransaction, "head" | "get">;
export const MAX_TIMER_DELAY_MS = 2147483647;
const epochClockId = (epochId: string) => `clock-${digest(epochId)}`;
function validateTime(now: number) { if (!Number.isSafeInteger(now) || now < 0) throw new Error("Invalid research clock time"); }
function transition(clock: ActiveClock, running: boolean, now: number): ActiveClock {
  const activeMs = activeTime(clock, now);
  if (!Number.isSafeInteger(activeMs)) throw new Error("Research active-time capacity exhausted");
  return { activeMs, runningSince: running ? now : null };
}
export class ResearchTimeLimitError extends Error {
  constructor(readonly reason: "absolute_deadline_exhausted" | "active_time_exhausted" | "epoch_active_time_exhausted") { super(reason); }
  get local() { return this.reason === "epoch_active_time_exhausted"; }
}
export function epochActiveTime(view: ClockReader, epochId: string, now = Date.now()) {
  return activeTime(view.get<{ clock: ActiveClock }>("scope_status", epochClockId(epochId))?.data.clock, now);
}
/** 与生命周期提交组合使用；暂停、冷却及外部等待必须停止活动时钟。 */
export function transitionResearchClock(tx: ResearchTransaction, running: boolean, epochId: string | null = tx.head.currentEpochId, now = Date.now()) {
  validateTime(now);
  if (running && !["created", "running"].includes(tx.head.lifecycle)) throw new Error("Inactive research cannot start an active clock");
  tx.head.clock = transition(tx.head.clock, running, now);
  if (epochId) {
    const epoch = tx.get("epoch", epochId); if (!epoch || epoch.data.runId !== tx.head.runId) throw new Error("Invalid research epoch clock scope");
    const id = epochClockId(epochId), prior = tx.get<{ clock: ActiveClock }>("scope_status", id);
    tx.put("scope_status", id, { runId: tx.head.runId, epochId, category: "epoch_clock", clock: transition(prior?.data.clock ?? { activeMs: epoch.data.activeMs ?? 0, runningSince: null }, running, now) }, prior?.revision ?? 0);
  }
}
export function checkResearchTime(view: ClockReader, epochId: string | null = view.head.currentEpochId, now = Date.now()) {
  validateTime(now);
  const policy = readAuthorization(view).policy;
  if (policy.deadline !== null && now >= Date.parse(policy.deadline)) throw new ResearchTimeLimitError("absolute_deadline_exhausted");
  if (policy.activeTimeLimitMs !== null && activeTime(view.head.clock, now) >= policy.activeTimeLimitMs) throw new ResearchTimeLimitError("active_time_exhausted");
  if (epochId && epochActiveTime(view, epochId, now) >= policy.epoch.activeTimeLimitMs) throw new ResearchTimeLimitError("epoch_active_time_exhausted");
}
export function researchClockTransition(store: ResearchStore, running: boolean, epochId?: string | null, now = Date.now()) {
  return store.transact(running ? "research_clock_started" : "research_clock_stopped", { now }, tx => { transitionResearchClock(tx, running, epochId, now); });
}
export interface ResearchTimerOptions {
  signal?: AbortSignal; now?: () => number;
  sleep?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
}
/** 重新计算剩余时间，不将平台最大 delay 当作最终截止时刻。 */
export async function waitResearchUntil(wakeAt: number, options: ResearchTimerOptions = {}) {
  validateTime(wakeAt);
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms, signal) => delay(ms, undefined, { signal }));
  for (;;) {
    options.signal?.throwIfAborted(); const current = now(); validateTime(current);
    if (current >= wakeAt) return;
    await researchAbortable(sleep(Math.min(MAX_TIMER_DELAY_MS, wakeAt - current), options.signal), options.signal);
  }
}
export function researchTimeSignal(view: ClockReader, epochId: string | null = view.head.currentEpochId, options: ResearchTimerOptions = {}) {
  const now = options.now ?? Date.now, started = now(), policy = readAuthorization(view).policy;
  const ends = [policy.deadline === null ? Infinity : Date.parse(policy.deadline), policy.activeTimeLimitMs === null || view.head.clock.runningSince === null ? Infinity : started + Math.max(0, policy.activeTimeLimitMs - activeTime(view.head.clock, started))];
  if (epochId) {
    const clock = view.get<{ clock: ActiveClock }>("scope_status", epochClockId(epochId))?.data.clock;
    if (clock?.runningSince !== null && clock?.runningSince !== undefined) ends.push(started + Math.max(0, policy.epoch.activeTimeLimitMs - activeTime(clock, started)));
  }
  const end = Math.min(...ends), controller = new AbortController(), stop = new AbortController(); let disposed = false;
  const relay = () => { controller.abort(options.signal!.reason); stop.abort(); };
  if (options.signal?.aborted) relay(); else options.signal?.addEventListener("abort", relay, { once: true });
  if (Number.isFinite(end)) void waitResearchUntil(end, { ...options, signal: stop.signal }).then(() => {
    if (!disposed) controller.abort(new ResearchTimeLimitError(ends[0] === end ? "absolute_deadline_exhausted" : ends[1] === end ? "active_time_exhausted" : "epoch_active_time_exhausted"));
  }).catch(error => { if (!disposed && !stop.signal.aborted) controller.abort(error); });
  return { signal: controller.signal, dispose() { disposed = true; stop.abort(); options.signal?.removeEventListener("abort", relay); } };
}
