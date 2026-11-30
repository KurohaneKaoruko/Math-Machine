import { existsSync } from "node:fs";
import { join } from "node:path";
import { RunControl } from "../runtime/control.js";
import { inspectRun } from "../runtime/control-channel.js";
import { solve, research, type SolveOptions } from "../workflow/solve.js";
import { resume, type ResumeOptions } from "../workflow/resume.js";
import type { Snapshot, StoredEvent } from "../storage/store.js";
function freeze<T>(value: T): T {
  if (value && typeof value === "object") { Object.freeze(value); Object.values(value).forEach(freeze); }
  return value;
}
export interface RunHandle {
  readonly directory: string;
  readonly result: Promise<Readonly<Snapshot>>;
  subscribe(listener: (event: Readonly<StoredEvent>) => void): () => void;
  snapshot(): Readonly<Snapshot> | null;
  pause(): void;
  cancel(): void;
}
function start<T extends SolveOptions | ResumeOptions>(options: T, execute: (options: T) => Promise<Snapshot>): RunHandle {
  const control = options.control ?? new RunControl(), listeners = new Set<(event: Readonly<StoredEvent>) => void>();
  const onEvent = (event: StoredEvent) => {
    const immutable = freeze(event);
    for (const listener of [options.onEvent, ...listeners]) { try { listener?.(immutable); } catch { /* 订阅者错误不能改变运行 */ } }
  };
  const result = Promise.resolve().then(() => execute({ ...options, control, onEvent })).then(freeze);
  return Object.freeze({ directory: options.directory, result,
    subscribe(listener: (event: Readonly<StoredEvent>) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    snapshot() { return existsSync(join(options.directory, "run.sqlite")) ? freeze(inspectRun(options.directory)) : null; },
    pause() { control.request("pause"); }, cancel() { control.request("cancel"); },
  });
}
export const startSolve = (options: SolveOptions) => start(options, solve);
export const startResearch = (options: SolveOptions) => start(options, research);
export const startResume = (options: ResumeOptions) => start(options, resume);
