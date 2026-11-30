import { existsSync, lstatSync, readdirSync, statfsSync } from "node:fs";
import { join } from "node:path";
import { atomicWrite, safePath } from "./artifacts.js";

export interface StorageCapacityLimits { maxStorageBytes: number | null; minFreeBytes: number }
export interface StorageMeasurement { usedBytes: number; freeBytes: number }
export interface ReliableCommit { stateVersion: number; lastCommitHash: string }
export class ResearchStorageCapacityError extends Error {
  readonly reason = "storage_capacity";
  constructor(readonly measurement: StorageMeasurement, readonly requiredBytes: number) { super("Research storage capacity is insufficient; no new external dispatch is allowed"); }
}
export class ResearchPersistenceError extends Error {
  readonly reason = "persistence_failure";
  constructor(readonly lastReliableCommit: ReliableCommit | null, readonly operation: string, cause: unknown) {
    super(`Research persistence failed during ${operation}; last reliable commit: ${lastReliableCommit?.stateVersion ?? "none"}; the requested change is not confirmed saved`, { cause });
  }
}
const databaseFiles = new Set(["run.sqlite", "run.sqlite-wal", "run.sqlite-shm"]);
function fileBytes(path: string) { return existsSync(path) ? lstatSync(path).size : 0; }
function initialOtherBytes(root: string, relative = ""): number {
  let total = 0;
  for (const name of readdirSync(join(root, relative))) {
    if (!relative && databaseFiles.has(name)) continue;
    const path = join(root, relative, name), entry = lstatSync(path);
    if (entry.isSymbolicLink()) throw new Error("Symlink in research storage is forbidden");
    total += entry.isDirectory() ? initialOtherBytes(root, join(relative, name)) : entry.size;
  }
  return total;
}

/** 启动时核对已有文件；单写者通过 writeFile 计量新产物，热检查只 stat 三个 SQLite 文件。 */
export class ResearchStorageCapacity {
  private otherBytes: number;
  private limits: StorageCapacityLimits;
  constructor(readonly root: string, limits: Partial<StorageCapacityLimits> = {}, private probe?: () => StorageMeasurement) {
    this.otherBytes = probe ? 0 : initialOtherBytes(root);
    this.limits = { maxStorageBytes: null, minFreeBytes: 64 * 1024 * 1024, ...limits };
    this.validate(this.limits);
  }
  private validate(limits: StorageCapacityLimits) {
    for (const value of [limits.maxStorageBytes, limits.minFreeBytes]) if (value !== null && (!Number.isSafeInteger(value) || value < 0)) throw new Error("Invalid research storage limits");
  }
  setLimits(limits: StorageCapacityLimits) { this.validate(limits); this.limits = { ...limits }; }
  measure(): StorageMeasurement {
    if (this.probe) return this.probe();
    const fs = statfsSync(this.root, { bigint: true });
    return { usedBytes: this.otherBytes + [...databaseFiles].reduce((sum, name) => sum + fileBytes(join(this.root, name)), 0), freeBytes: Number(fs.bavail * fs.bsize) };
  }
  assertAvailable(estimatedBytes = 0, emergency = false) {
    if (!Number.isSafeInteger(estimatedBytes) || estimatedBytes < 0) throw new Error("Invalid research storage estimate");
    const measurement = this.measure(), safety = emergency ? 0 : this.limits.minFreeBytes;
    if (![measurement.usedBytes, measurement.freeBytes].every(n => Number.isFinite(n) && n >= 0)) throw new Error("Invalid research storage measurement");
    const required = estimatedBytes + safety;
    if (!Number.isSafeInteger(required) || measurement.freeBytes < required || this.limits.maxStorageBytes !== null && this.limits.maxStorageBytes - measurement.usedBytes < required) throw new ResearchStorageCapacityError(measurement, required);
    return measurement;
  }
  writeFile(relative: string, bytes: string | Buffer) {
    const target = safePath(this.root, relative);
    if (databaseFiles.has(relative)) throw new Error("SQLite files cannot be replaced as artifacts");
    const length = Buffer.byteLength(bytes), before = fileBytes(target);
    this.assertAvailable(length + 4096);
    atomicWrite(this.root, relative, bytes);
    this.otherBytes += length - before;
  }
}
export function isPersistenceFailure(error: unknown) {
  const value = error as { code?: string; errcode?: number; message?: string };
  return ["ENOSPC", "EDQUOT", "EIO", "EROFS"].includes(value?.code ?? "") || [8, 10, 11, 13, 14, 26].includes((value?.errcode ?? -1) & 255) || /database or disk is full|disk I\/O error|readonly database/i.test(value?.message ?? "");
}
