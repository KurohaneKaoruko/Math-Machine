import { DatabaseSync } from "node:sqlite";
import { safePath } from "./artifacts.js";
import { closeSync, openSync, readSync, rmSync } from "node:fs";
import { readOnlyCopy } from "./store.js";

/** 只读判别，未知版本失败关闭；绝不尝试另一写格式或隐式迁移。 */
export function runFormat(directory: string): 1 | 2 {
  const path = safePath(directory, "run.sqlite"), fd = openSync(path, "r"), header = Buffer.alloc(100);
  try { if (readSync(fd, header, 0, 100, 0) !== 100 || header.subarray(0, 16).toString() !== "SQLite format 3\0") throw new Error("Invalid run database header"); } finally { closeSync(fd); }
  // schema 1 保留原有的逐字节只读保证；schema 2 使用活动 WAL 连接，不复制全库。
  const copy = header.readUInt32BE(60) === 2 ? null : readOnlyCopy(path);
  let db: DatabaseSync | undefined;
  try { db = new DatabaseSync(copy?.path ?? path, { readOnly: true }); const version = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version; if (version !== 1 && version !== 2) throw new Error(`Unsupported run schema ${version}; use a compatible version or explicit migration`); return version; }
  finally { db?.close(); if (copy) rmSync(copy.directory, { recursive: true, force: true }); }
}
