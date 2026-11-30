import { existsSync } from "node:fs";
import { join } from "node:path";
import { RunControl } from "../runtime/control.js";
import { inspect } from "./inspection.js";
import { solve, type SolveOptions } from "../workflow/solve.js";
import { research, type ResearchOptions } from "../workflow/research.js";
import { resume, type ResumeOptions } from "../workflow/resume.js";
import type { Snapshot, StoredEvent } from "../storage/store.js";
import type { RunSnapshot, RunEvent } from "./types.js";
function freeze<T>(value: T): T {
  if (value && typeof value === "object") { Object.freeze(value); Object.values(value).forEach(freeze); }
  return value;
}
export interface RunHandle<T extends RunSnapshot = RunSnapshot> {
  readonly directory: string;
  readonly result: Promise<Readonly<T>>;
  subscribe(listener: (event: Readonly<RunEvent>) => void): () => void;
  snapshot(): Readonly<RunSnapshot> | null;
  pause(): void;
  cancel(): void;
}
function start<T extends { directory: string; control?: RunControl; onEvent?: (event: any) => void }, R extends RunSnapshot>(options: T, execute: (options: T) => Promise<R>): RunHandle<R> {
  const control = options.control ?? new RunControl(), listeners = new Set<(event: Readonly<RunEvent>) => void>();
  const onEvent = (event: RunEvent) => {
    const immutable = freeze(event);
    for (const listener of [options.onEvent, ...listeners]) { try { listener?.(immutable); } catch { /* 订阅者错误不能改变运行 */ } }
  };
  const result = Promise.resolve().then(() => execute({ ...options, control, onEvent })).then(freeze);
  return Object.freeze({ directory: options.directory, result,
    subscribe(listener: (event: Readonly<RunEvent>) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    snapshot() { return existsSync(join(options.directory, "run.sqlite")) ? freeze(inspect(options.directory)) : null; },
    pause() { control.request("pause"); }, cancel() { control.request("cancel"); },
  });
}
export const startSolve = (options: SolveOptions) => start(options, solve);
export const startResearch = (options: ResearchOptions) => start(options, research);
export const startResume = (options: ResumeOptions) => start(options, resume);
