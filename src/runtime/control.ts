import type { RunStore } from "../storage/store.js";
import { ResearchStore } from "../storage/research-store.js";
import { requestResearchControl } from "../research/lifecycle.js";
type ControlledStore = RunStore | ResearchStore;
export type ControlAction = "pause" | "cancel";
export class RunControl {
  private readonly root = new AbortController();
  private readonly children = new Map<string, AbortController>();
  private store?: ControlledStore;
  action: ControlAction | null = null;
  get signal() { return this.root.signal; }
  attach(store: ControlledStore) { this.store = store; if (this.action) this.persist(); }
  detach() { this.store = undefined; }
  request(action: ControlAction) {
    if (this.action === "cancel" || this.action === action) return;
    this.action = action; this.persist(); this.root.abort(new Error(`run_${action}_requested`));
  }
  private persist() {
    if (this.store instanceof ResearchStore) { requestResearchControl(this.store, this.action!); return; }
    this.store?.update("control_requested", { action: this.action }, s => {
      if (!["completed", "cancelled"].includes(s.lifecycle)) s.lifecycle = this.action === "pause" ? "pausing" : "cancelling";
    });
  }
  private child(key: string, parent: AbortSignal) {
    let child = this.children.get(key);
    if (!child) {
      child = new AbortController(); this.children.set(key, child);
      if (parent.aborted) child.abort(parent.reason); else parent.addEventListener("abort", () => child!.abort(parent.reason), { once: true });
    }
    return child.signal;
  }
  task(branchId: string, taskId: string) { return this.child(`task:${taskId}`, this.child(`branch:${branchId}`, this.root.signal)); }
  attempt(branchId: string, taskId: string, attemptId: string) { return this.child(`attempt:${attemptId}`, this.task(branchId, taskId)); }
}
const controls = new WeakMap<ControlledStore, RunControl>();
export function attachControl(store: ControlledStore, control: RunControl) { controls.set(store, control); control.attach(store); }
export function detachControl(store: ControlledStore, control: RunControl) { if (controls.get(store) === control) { controls.delete(store); control.detach(); } }
export function controlFor(store: ControlledStore) { return controls.get(store); }
export function combinedSignal(...signals: (AbortSignal | undefined)[]) { const present = signals.filter((s): s is AbortSignal => !!s); return present.length ? AbortSignal.any(present) : undefined; }
/** 即使第三方流忽略 signal，也不让宿主无限等待它；真正网络仍由 SDK signal 取消。 */
export async function* abortable<T>(stream: AsyncIterable<T>, signal?: AbortSignal) {
  const iterator = stream[Symbol.asyncIterator]();
  try {
    while (true) {
      signal?.throwIfAborted(); let abort!: () => void;
      const cancelled = new Promise<never>((_, reject) => { abort = () => reject(signal?.reason); signal?.addEventListener("abort", abort, { once: true }); });
      let next: IteratorResult<T>;
      try { next = await Promise.race([iterator.next(), cancelled]); } finally { signal?.removeEventListener("abort", abort); }
      if (next.done) return; yield next.value;
    }
  } finally { if (signal?.aborted) void iterator.return?.().catch(() => {}); }
}
