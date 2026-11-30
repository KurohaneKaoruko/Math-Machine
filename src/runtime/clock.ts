import type { RunStore } from "../storage/store.js";
export function activeTime(clock: any, now = Date.now()): number {
  return (clock?.activeMs ?? 0) + (clock?.runningSince !== null && clock?.runningSince !== undefined ? Math.max(0, now - clock.runningSince) : 0);
}
export function clockTransition(store: RunStore, running: boolean, now = Date.now()) {
  store.update(running ? "active_clock_started" : "active_clock_stopped", { now }, state => {
    const activeMs = activeTime(state.clock, now); state.clock = { activeMs, runningSince: running ? now : null };
  });
}
export function checkTime(state: any, now = Date.now()) {
  if (state.deadline && now >= Date.parse(state.deadline)) throw new Error("absolute_deadline_exhausted");
  if (state.activeTimeLimitMs !== null && state.activeTimeLimitMs !== undefined && activeTime(state.clock, now) >= state.activeTimeLimitMs) throw new Error("active_time_exhausted");
}
export function timeSignal(state: any): AbortSignal | undefined {
  const deadlines = [state.deadline ? Date.parse(state.deadline) - Date.now() : Infinity, state.activeTimeLimitMs !== null && state.activeTimeLimitMs !== undefined ? state.activeTimeLimitMs - activeTime(state.clock) : Infinity];
  const ms = Math.min(...deadlines); return Number.isFinite(ms) ? AbortSignal.timeout(Math.min(2147483647, Math.max(0, Math.floor(ms)))) : undefined;
}
