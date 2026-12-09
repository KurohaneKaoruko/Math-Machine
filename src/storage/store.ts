import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { mkdirSync, existsSync, lstatSync, mkdtempSync, copyFileSync, statSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { assertJson } from "../domain/schemas.js";
import { redactor } from "./redaction.js";
import { assertEpistemicState } from "../domain/states.js";

export function canonical(value: unknown): string {
  assertJson(value);
  const sort = (v: any): any => Array.isArray(v) ? v.map(sort) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sort(v[k])])) : v;
  return JSON.stringify(sort(value));
}
export const digest = (value: unknown) => createHash("sha256").update(canonical(value)).digest("hex");
export const cleanJson = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
export interface StoredEvent { sequence: number; stateVersion: number; type: string; payload: unknown; previousHash: string; hash: string }
export interface Snapshot { schemaVersion: 1; stateVersion: number; [key: string]: any }

/** SQLite mode=ro 仍会写原目录的 shm；immutable 又会忽略活动 WAL。
 * 因而复制主库与 WAL（不复制 shm），前后检查文件身份／mtime／大小，
 * 在临时目录中进行 SQLite 的正常 WAL 读取。变动过快时有界失败，不返回半份快照。 */
export function readOnlyCopy(path: string) {
  const directory = mkdtempSync(join(existsSync("/tmp/opencode") ? "/tmp/opencode" : tmpdir(), "mm-read-"));
  const stamp = (file: string) => {
    if (!existsSync(file)) return null;
    if (lstatSync(file).isSymbolicLink()) throw new Error("Unsafe SQLite/WAL symlink");
    const s = statSync(file, { bigint: true }); return `${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
  };
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const before = [stamp(path), stamp(path + "-wal")];
      const target = join(directory, "run.sqlite"); copyFileSync(path, target);
      if (before[1] !== null) copyFileSync(path + "-wal", target + "-wal"); else rmSync(target + "-wal", { force: true });
      if (JSON.stringify(before) === JSON.stringify([stamp(path), stamp(path + "-wal")])) return { directory, path: target };
    }
    throw new Error("Run changes too quickly for a stable read-only snapshot; retry inspect");
  } catch (error) { rmSync(directory, { recursive: true, force: true }); throw error; }
}

/** 所有事务回调同步且短小，不能持有事务跨越模型或 worker 等待。 */
export class RunStore {
  readonly db: DatabaseSync;
  onCommit?: (event: StoredEvent) => void;
  private snapshotDirectory?: string;
  constructor(readonly directory: string, readonly readOnly = false, readonly sanitize: (v: any) => any = redactor([], process.env, { preserveStructuralPaths: true })) {
    if (!readOnly) mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (lstatSync(directory).isSymbolicLink()) throw new Error("Symlink run directory is forbidden");
    const path = join(directory, "run.sqlite");
    if (existsSync(path) && lstatSync(path).isSymbolicLink()) throw new Error("Symlink database is forbidden");
    if (readOnly) {
      const copy = readOnlyCopy(path); this.snapshotDirectory = copy.directory;
      try { this.db = new DatabaseSync(copy.path, { readOnly: true }); }
      catch (error) { rmSync(copy.directory, { recursive: true, force: true }); throw error; }
    } else this.db = new DatabaseSync(path);
    if (readOnly) { this.db.exec("PRAGMA query_only=ON"); this.checkVersion(); return; }
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=2000");
    const v = this.db.prepare("PRAGMA user_version").get() as { user_version: number };
    if (v.user_version === 0) this.db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE state (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE events (sequence INTEGER PRIMARY KEY, version INTEGER NOT NULL, type TEXT NOT NULL, payload TEXT NOT NULL, previous_hash TEXT NOT NULL, hash TEXT NOT NULL);
      PRAGMA user_version=1;
      COMMIT;`);
    this.checkVersion();
  }
  private checkVersion() {
    const v = this.db.prepare("PRAGMA user_version").get() as { user_version: number };
    if (v.user_version !== 1) { this.close(); throw new Error("Incompatible storage schema; create a new run or migrate explicitly"); }
  }
  initialize(data: Record<string, unknown>) {
    if (this.readOnly) throw new Error("Read-only store");
    if (this.db.prepare("SELECT id FROM state WHERE id=1").get()) throw new Error("Run already initialized");
    const initial = this.sanitize(cleanJson({ ...data, schemaVersion: 1, stateVersion: 0 }));
    this.db.prepare("INSERT INTO state VALUES(1,0,?)").run(canonical(initial));
    this.update("run_created", {}, () => {});
  }
  snapshot<T extends Snapshot = Snapshot>(): T {
    const row = this.db.prepare("SELECT version,data FROM state WHERE id=1").get() as { version: number; data: string } | undefined;
    if (!row) throw new Error("Missing committed run state");
    const state = JSON.parse(row.data);
    if (state.schemaVersion !== 1 || state.stateVersion !== row.version) throw new Error("Corrupt state version");
    return state;
  }
  update<T extends Snapshot = Snapshot>(type: string, payload: unknown, mutate: (state: T) => void): T {
    if (this.readOnly) throw new Error("Read-only store");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const state = this.snapshot<T>();
      const immutableProblems = canonical(state.problems ?? []), originalInput = canonical(state.originalInput ?? null);
      const priorProblemCount = state.problems?.length ?? 0;
      const result = mutate(state) as unknown;
      if (result && typeof (result as any).then === "function") throw new Error("Async storage transactions are forbidden");
      if (canonical((state.problems ?? []).slice(0, priorProblemCount)) !== immutableProblems || canonical(state.originalInput ?? null) !== originalInput) throw new Error("Immutable original problem/revision cannot be overwritten; append a revision");
      state.stateVersion++;
      const sanitized = this.sanitize(cleanJson(state));
      assertEpistemicState(sanitized);
      const last = this.db.prepare("SELECT sequence,hash FROM events ORDER BY sequence DESC LIMIT 1").get() as { sequence: number; hash: string } | undefined;
      const event = { sequence: (last?.sequence ?? 0) + 1, stateVersion: state.stateVersion, type, payload: { data: this.sanitize(cleanJson(payload)), stateHash: digest(sanitized) }, previousHash: last?.hash ?? "0".repeat(64) };
      this.db.prepare("INSERT INTO events VALUES(?,?,?,?,?,?)").run(event.sequence, event.stateVersion, type, canonical(event.payload), event.previousHash, digest(event));
      this.db.prepare("UPDATE state SET version=?,data=? WHERE id=1").run(state.stateVersion, canonical(sanitized));
      this.db.exec("COMMIT");
      // 订阅只观察已提交的脱敏事件；消费者失败不能回滚或中断运行。
      try { this.onCommit?.(cleanJson({ ...event, hash: digest(event) })); } catch { /* 观察者不参与事务 */ }
      return sanitized;
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }
  events(): StoredEvent[] {
    const rows = this.db.prepare("SELECT * FROM events ORDER BY sequence").all() as any[];
    return rows.map(r => ({ sequence: r.sequence, stateVersion: r.version, type: r.type, payload: JSON.parse(r.payload), previousHash: r.previous_hash, hash: r.hash }));
  }
  verify() {
    const integrity = this.db.prepare("PRAGMA integrity_check").get() as Record<string, string>;
    if (Object.values(integrity)[0] !== "ok") throw new Error("SQLite integrity check failed");
    const state = this.snapshot();
    let previous = "0".repeat(64), seq = 0;
    const events = this.events();
    for (const event of events) {
      const { hash, ...data } = event;
      if (event.sequence !== ++seq || event.stateVersion !== seq || event.previousHash !== previous || digest(data) !== hash) throw new Error(`Event integrity error at sequence ${seq}`);
      previous = hash;
    }
    if (state.stateVersion !== seq) throw new Error("Missing event or state/event version mismatch");
    if ((events.at(-1)?.payload as any)?.stateHash !== digest(state)) throw new Error("Committed state digest mismatch");
    return { stateVersion: state.stateVersion, events: seq };
  }
  close() { this.db.close(); if (this.snapshotDirectory) rmSync(this.snapshotDirectory, { recursive: true, force: true }); }
}
