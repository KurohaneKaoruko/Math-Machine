import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { Semaphore } from "../runtime/semaphore.js";
import { canonical } from "../storage/store.js";

export interface WorkerLimits { wallMs: number; cpuSeconds: number; memoryMiB: number; fileBytes: number; descriptors: number; maxInputBytes: number; maxOutputBytes: number }
export const DEFAULT_WORKER_LIMITS: WorkerLimits = { wallMs: 8000, cpuSeconds: 6, memoryMiB: 512, fileBytes: 1_048_576, descriptors: 32, maxInputBytes: 262_144, maxOutputBytes: 1_048_576 };
export const WORKER_VERSION = "1.0.0";
const localPython = fileURLToPath(new URL("../../../.math-venv/bin/python", import.meta.url));
export const DEFAULT_PYTHON = process.env.MATH_MACHINE_PYTHON ?? (existsSync(localPython) ? localPython : "python3");
const workerFile = fileURLToPath(new URL("../../../workers/math/worker.py", import.meta.url));
const workers = new Semaphore(2);
export interface WorkerExecution { result: any; stdout: string; stderr: string; exitCode: number | null; signal: string | null; durationMs: number; pid: number; limits: WorkerLimits; workerVersion: string }
export class WorkerError extends Error {
  constructor(readonly reason: string, readonly execution: Omit<WorkerExecution, "result">) { super(`Mathematics worker ${reason}: ${execution.stderr.slice(0, 256)}`); this.name = "WorkerError"; }
}

/** 仅给可信固定程序提供资源受限进程；不是敌意代码或网络/文件隔离沙箱。 */
export async function runBoundedProcess(request: unknown, options: { python?: string; file?: string; limits?: Partial<WorkerLimits>; signal?: AbortSignal } = {}): Promise<WorkerExecution> {
  if (process.platform !== "linux") throw new Error("Strict math execution requires verified Linux resource limits");
  const limits = { ...DEFAULT_WORKER_LIMITS, ...options.limits };
  if (Object.values(limits).some(n => !Number.isSafeInteger(n) || n < 1) || limits.descriptors < 16 || limits.memoryMiB < 16) throw new Error("Invalid mandatory worker limits");
  const input = canonical(request);
  if (Buffer.byteLength(input) > limits.maxInputBytes) throw new Error("Worker input byte limit");
  options.signal?.throwIfAborted();
  return await new Promise<WorkerExecution>((resolve, reject) => {
    const start = performance.now();
    const child = spawn(options.python ?? DEFAULT_PYTHON, ["-I", options.file ?? workerFile, JSON.stringify(limits)], { detached: true, stdio: ["pipe", "pipe", "pipe"], env: { PATH: "/usr/bin:/bin", LANG: "C.UTF-8" } });
    let stdout = Buffer.alloc(0), stderr = Buffer.alloc(0), reason = "", killTimer: ReturnType<typeof setTimeout> | undefined;
    const groupKill = (signal: NodeJS.Signals) => { if (child.pid) { try { process.kill(-child.pid, signal); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ESRCH") reason ||= "cleanup_failed"; } } };
    const stop = (why: string) => { if (reason) return; reason = why; groupKill("SIGTERM"); killTimer = setTimeout(() => groupKill("SIGKILL"), 150); };
    const abort = () => stop("cancelled");
    const timer = setTimeout(() => stop("timed_out"), limits.wallMs);
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) abort();
    child.stdout.on("data", (data: Buffer) => { const size = stdout.length + stderr.length + data.length; stdout = Buffer.concat([stdout, data]).subarray(0, limits.maxOutputBytes); if (size > limits.maxOutputBytes) stop("output_limit"); });
    child.stderr.on("data", (data: Buffer) => { const size = stdout.length + stderr.length + data.length; stderr = Buffer.concat([stderr, data]).subarray(0, limits.maxOutputBytes); if (size > limits.maxOutputBytes) stop("output_limit"); });
    child.stdin.on("error", () => {});
    child.on("error", e => { reason ||= "spawn_failed"; stderr = Buffer.from(String(e)); });
    child.on("close", (exitCode, signal) => {
      clearTimeout(timer); if (killTimer) clearTimeout(killTimer); options.signal?.removeEventListener("abort", abort);
      if (reason) groupKill("SIGKILL");
      const execution = { stdout: stdout.toString("utf8"), stderr: stderr.toString("utf8"), exitCode, signal, durationMs: performance.now() - start, pid: child.pid ?? -1, limits, workerVersion: WORKER_VERSION };
      if (reason) return reject(new WorkerError(reason, execution));
      let envelope: any;
      try { envelope = JSON.parse(execution.stdout); } catch { return reject(new WorkerError("invalid_output", execution)); }
      if (exitCode !== 0 || envelope.ok !== true || envelope.schemaVersion !== 1) {
        execution.stderr += JSON.stringify(envelope.error ?? {}); return reject(new WorkerError("failed", execution));
      }
      resolve({ ...execution, result: envelope.result });
    });
    child.stdin.end(input);
  });
}

export async function runMath(request: object, options: { python?: string; limits?: Partial<WorkerLimits>; signal?: AbortSignal } = {}) {
  return workers.use(() => runBoundedProcess({ schemaVersion: 1, ...request }, options), options.signal);
}
