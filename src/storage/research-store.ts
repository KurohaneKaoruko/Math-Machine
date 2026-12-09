import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { existsSync, lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { assertJson, type JsonValue } from "../domain/schemas.js";
import { parseResearchRecord, type ResearchHead } from "../domain/research.js";
import { canonical, cleanJson, digest } from "./store.js";
import { redactor } from "./redaction.js";
import { ArtifactStore } from "./artifacts.js";
import { METRICS, type Demand, type Metric } from "../runtime/budget.js";
import { emptyUsage, reservationScopes, usageRecordId, validateDemand, validateReservation, type ResearchReservation, type ReservationInput, type UsageLevel, type UsageTotals } from "./research-ledger.js";
import { decodeResearchCursor, encodeResearchCursor } from "./research-cursor.js";
import { ResearchStorageCapacity, ResearchPersistenceError, isPersistenceFailure, type ReliableCommit, type StorageCapacityLimits, type StorageMeasurement } from "./research-capacity.js";

export const RECORD_KINDS = ["problem", "branch", "task", "plan", "claim", "review", "attempt", "evidence", "route", "epoch", "agenda", "note", "progress", "blocker", "answer", "lemma_goal", "review_witnesses", "artifact", "configuration", "authorization", "reservation", "action", "cache", "fingerprint", "scope_status", "relation"] as const;
export type RecordKind = typeof RECORD_KINDS[number];
export interface ResearchRecord<T = any> { kind: RecordKind; id: string; revision: number; sequence: number; sha256: string; data: T }
export interface RecordChange { kind: RecordKind; id: string; revision: number; sha256: string }
export interface ResearchCommit {
  sequence: number; previousHash: string; type: string; payload: JsonValue; changes: RecordChange[];
  headHash: string; action: { key: string; inputDigest: string; result: JsonValue } | null; hash: string;
}
interface RecordRow { kind: RecordKind; id: string; revision: number; sequence: number; sha256: string; data: string; problem_id: string | null; branch_id: string | null; route_id: string | null; epoch_id: string | null; status: string | null }
interface CommitRow { sequence: number; previous_hash: string; type: string; payload: string; changes: string; head_hash: string; action: string | null; hash: string }
export interface ResearchStoreOptions { readOnly?: boolean; sanitize?: (value: any) => any; storage?: Partial<StorageCapacityLimits>; capacityProbe?: () => StorageMeasurement }
export interface ResearchHistoryQuery { kind?: RecordKind; problemId?: string; branchId?: string; routeId?: string; epochId?: string; cursor?: string; limit?: number }
export interface ResearchHistoryPage<T = any> { schemaVersion: 2; runId: string; stateVersion: number; records: ResearchRecord<T>[]; nextCursor: string | null }
export interface ResearchTransaction {
  readonly head: ResearchHead;
  get<T = any>(kind: RecordKind, id: string): ResearchRecord<T> | null;
  put<T>(kind: RecordKind, id: string, data: T, expectedRevision?: number): ResearchRecord<T>;
  link(fromKind: RecordKind, fromId: string, relation: string, toKind: RecordKind, toId: string): string;
  usage(level: UsageLevel, scope: string): UsageTotals;
  reserve(input: ReservationInput): ResearchReservation;
  settle(id: string, actual: Demand | null, source: string, unknownMetrics?: Metric[]): ResearchReservation;
}
const validId = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
function checkKey(kind: RecordKind, id: string) {
  if (!RECORD_KINDS.includes(kind) || !validId.test(id)) throw new Error("Invalid research record key");
}
function fields(data: any) {
  const scope = ["problemId", "branchId", "routeId", "epochId"].map(key => typeof data?.[key] === "string" ? data[key] : null);
  const status = data?.status ?? data?.executionStatus ?? data?.validityStatus ?? data?.phase;
  return [...scope, typeof status === "string" ? status : null] as (string | null)[];
}
function recordHash(kind: RecordKind, id: string, revision: number, data: unknown) { return digest({ kind, id, revision, data }); }
function headHash(head: ResearchHead) { return digest({ ...head, lastCommitHash: "0".repeat(64) }); }
function commitFrom(row: CommitRow): ResearchCommit {
  return { sequence: row.sequence, previousHash: row.previous_hash, type: row.type, payload: JSON.parse(row.payload), changes: JSON.parse(row.changes), headHash: row.head_hash, action: row.action ? JSON.parse(row.action) : null, hash: row.hash };
}

/** 研究格式 2：短同步事务只提交改变的记录，禁止裁剪快照写回。写者锁由运行控制层持有。 */
export class ResearchStore {
  readonly db: DatabaseSync;
  readonly readOnly: boolean;
  readonly sanitize: (value: any) => any;
  onCommit?: (event: ResearchCommit) => void;
  readonly metrics = { rowsRead: 0, serializedBytes: 0 };
  private inTransaction = false;
  private transactionToken?: symbol;
  private pending?: { sequence: number; changes: RecordChange[] };
  private pendingUsage?: Map<string, { level: UsageLevel; scope: string; totals: UsageTotals }>;
  private capacity?: ResearchStorageCapacity;
  private lastReliableCommit: ReliableCommit | null = null;
  private writeFailure?: ResearchPersistenceError;
  constructor(readonly directory: string, options: ResearchStoreOptions = {}) {
    this.readOnly = options.readOnly ?? false;
    this.sanitize = options.sanitize ?? redactor([], process.env, { truncatePublicText: false, preserveStructuralPaths: true });
    if (!this.readOnly) mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (lstatSync(directory).isSymbolicLink()) throw new Error("Symlink research directory is forbidden");
    const path = join(directory, "run.sqlite");
    if (existsSync(path)) {
      if (lstatSync(path).isSymbolicLink()) throw new Error("Symlink database is forbidden");
      const inspect = new DatabaseSync(path, { readOnly: true });
      try { const version = (inspect.prepare("PRAGMA user_version").get() as { user_version: number }).user_version; if (version !== 2) throw new Error("Incompatible research storage schema; inspect with the matching reader or create a new run; no implicit migration"); }
      finally { inspect.close(); }
    } else if (this.readOnly) throw new Error("Research database does not exist");
    if (!this.readOnly) { this.capacity = new ResearchStorageCapacity(directory, options.storage, options.capacityProbe); this.capacity.assertAvailable(existsSync(path) ? 0 : 256 * 1024); }
    this.db = new DatabaseSync(path, { readOnly: this.readOnly });
    try {
      if (this.readOnly) { this.db.exec("PRAGMA query_only=ON; PRAGMA busy_timeout=2000"); return; }
      // WAL 打开／恢复本身可能与另一连接争锁，必须先安装有限等待，再执行相关 PRAGMA。
      this.db.exec("PRAGMA busy_timeout=2000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA wal_autocheckpoint=256; PRAGMA journal_size_limit=16777216");
      const initializing = (this.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version === 0;
      if (initializing) this.db.exec(`
        BEGIN IMMEDIATE;
        CREATE TABLE run_head (id INTEGER PRIMARY KEY CHECK(id=1), sequence INTEGER NOT NULL, data TEXT NOT NULL, sha256 TEXT NOT NULL);
        CREATE TABLE commits (sequence INTEGER PRIMARY KEY, previous_hash TEXT NOT NULL, type TEXT NOT NULL, payload TEXT NOT NULL, changes TEXT NOT NULL, head_hash TEXT NOT NULL, action TEXT, hash TEXT NOT NULL);
        CREATE TABLE records (kind TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL, sequence INTEGER NOT NULL, data TEXT NOT NULL, sha256 TEXT NOT NULL, problem_id TEXT, branch_id TEXT, route_id TEXT, epoch_id TEXT, status TEXT, PRIMARY KEY(kind,id));
        CREATE TABLE record_versions (kind TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL, sequence INTEGER NOT NULL, data TEXT NOT NULL, sha256 TEXT NOT NULL, problem_id TEXT, branch_id TEXT, route_id TEXT, epoch_id TEXT, status TEXT, PRIMARY KEY(kind,id,revision));
        CREATE INDEX records_scope ON records(kind,problem_id,branch_id,status,sequence,id);
        CREATE INDEX records_route ON records(kind,route_id,sequence,id);
        CREATE INDEX records_epoch ON records(kind,epoch_id,sequence,id);
        CREATE INDEX records_sequence ON records(kind,sequence,id);
        CREATE INDEX records_status ON records(kind,status,sequence,id);
        CREATE INDEX versions_sequence ON record_versions(sequence,kind,id);
        CREATE INDEX versions_kind ON record_versions(kind,sequence,id,revision);
        CREATE INDEX versions_branch ON record_versions(branch_id,sequence,kind,id,revision);
        CREATE INDEX versions_problem ON record_versions(problem_id,sequence,kind,id,revision);
        CREATE INDEX versions_route ON record_versions(route_id,sequence,kind,id,revision);
        CREATE INDEX versions_epoch ON record_versions(epoch_id,sequence,kind,id,revision);
        CREATE TABLE relations (id TEXT PRIMARY KEY, from_kind TEXT NOT NULL, from_id TEXT NOT NULL, relation TEXT NOT NULL, to_kind TEXT NOT NULL, to_id TEXT NOT NULL);
        CREATE INDEX relations_target ON relations(to_kind,to_id,relation);
        CREATE INDEX relations_source ON relations(from_kind,from_id,relation);
        CREATE INDEX relations_target_page ON relations(to_kind,to_id,relation,id);
        CREATE TABLE unique_actions (key TEXT PRIMARY KEY, input_digest TEXT NOT NULL, result TEXT NOT NULL, sequence INTEGER NOT NULL);
        CREATE TABLE reservations (id TEXT PRIMARY KEY, branch_id TEXT NOT NULL, epoch_id TEXT NOT NULL, status TEXT NOT NULL, data TEXT NOT NULL, revision INTEGER NOT NULL);
        CREATE TABLE usage_totals (level TEXT NOT NULL, scope TEXT NOT NULL, metric TEXT NOT NULL, amount REAL NOT NULL, PRIMARY KEY(level,scope,metric));
        CREATE VIEW epochs AS SELECT * FROM records WHERE kind='epoch';
        CREATE VIEW agenda AS SELECT * FROM records WHERE kind='agenda';
        CREATE VIEW notes AS SELECT * FROM records WHERE kind='note';
        PRAGMA user_version=2;
        COMMIT;`);
      this.db.exec("CREATE INDEX IF NOT EXISTS records_status ON records(kind,status,sequence,id); CREATE INDEX IF NOT EXISTS relations_target_page ON relations(to_kind,to_id,relation,id)");
      this.db.exec(`CREATE INDEX IF NOT EXISTS agenda_oldest ON records(json_extract(data,'$.lastSelectedOrdinal'),json_extract(data,'$.createdOrdinal'),id) WHERE kind='agenda' AND status='ready';
        CREATE INDEX IF NOT EXISTS agenda_priority ON records(json_extract(data,'$.priority') DESC,json_extract(data,'$.lastSelectedOrdinal'),json_extract(data,'$.createdOrdinal'),id) WHERE kind='agenda' AND status='ready'`);
      this.db.exec("CREATE INDEX IF NOT EXISTS notes_category ON records(problem_id,branch_id,json_extract(data,'$.category'),sequence DESC,id) WHERE kind='note'");
      this.db.exec("CREATE INDEX IF NOT EXISTS attempts_feedback ON records(problem_id,branch_id,sequence DESC,id) WHERE kind='attempt' AND (status IN ('failed','timed_out','cancelled') OR json_extract(data,'$.output.stopReason') IN ('length','pending','error','aborted'))");
      this.db.exec("CREATE INDEX IF NOT EXISTS claims_completion ON records(problem_id,branch_id,sequence DESC,id) WHERE kind='claim' AND json_extract(data,'$.scope')='original_goal' AND json_extract(data,'$.kind')='established' AND json_extract(data,'$.validityStatus')='current' AND json_extract(data,'$.coverage.complete')=1");
      this.db.exec("CREATE INDEX IF NOT EXISTS decisive_refutations ON records(sequence DESC,id) WHERE kind='scope_status' AND json_extract(data,'$.name')='refutations' AND json_extract(data,'$.value.global')=1");
      // 将格式标记落入主库：公共分派只读 100 字节即可区分旧格式，不复制长程历史。
      if (initializing) this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } catch (error) { this.db.close(); throw error; }
  }

  private encode(value: unknown) { const bytes = canonical(value); this.metrics.serializedBytes += Buffer.byteLength(bytes); return bytes; }
  private readHead(): ResearchHead | null {
    const row = this.db.prepare("SELECT sequence,data,sha256 FROM run_head WHERE id=1").get() as { sequence: number; data: string; sha256: string } | undefined;
    if (!row) return null;
    this.metrics.rowsRead++;
    const head = parseResearchRecord("ResearchHead", JSON.parse(row.data));
    if (row.sequence !== head.stateVersion || row.sha256 !== headHash(head)) throw new Error("Research head integrity mismatch");
    const latest = this.db.prepare("SELECT sequence,hash FROM commits ORDER BY sequence DESC LIMIT 1").get() as { sequence: number; hash: string } | undefined;
    this.metrics.rowsRead += latest ? 1 : 0;
    if (!latest || latest.sequence !== head.stateVersion || latest.hash !== head.lastCommitHash || this.readCommit(latest.sequence).headHash !== row.sha256) throw new Error("Research head/commit integrity mismatch");
    return head;
  }
  head(): ResearchHead { const head = this.readHead(); if (!head) throw new Error("Missing committed research head"); return head; }
  assertDispatchCapacity(estimatedBytes = 256 * 1024) {
    if (this.writeFailure) throw this.writeFailure;
    if (this.readOnly) throw new Error("Read-only research store cannot dispatch");
    return this.capacity!.assertAvailable(estimatedBytes);
  }
  setStorageLimits(limits: StorageCapacityLimits) { if (this.readOnly) throw new Error("Read-only research store"); this.capacity!.setLimits(limits); }
  measureStorage() { if (this.readOnly) throw new Error("Storage accounting requires the research writer"); return this.capacity!.measure(); }
  writeFile(relative: string, bytes: string | Buffer) {
    if (this.writeFailure) throw this.writeFailure;
    if (this.readOnly || this.inTransaction) throw new Error("Artifact writes require an idle research writer");
    try {
      if (!this.lastReliableCommit) { const head = this.readHead(); if (head) this.lastReliableCommit = { stateVersion: head.stateVersion, lastCommitHash: head.lastCommitHash }; }
      this.capacity!.writeFile(relative, bytes);
    }
    catch (error) { throw this.persistenceError(error, "artifact_write"); }
  }
  private persistenceError(error: unknown, operation: string) {
    if (isPersistenceFailure(error)) this.writeFailure = new ResearchPersistenceError(this.lastReliableCommit, operation, error);
    return this.writeFailure ?? error;
  }
  /** 只在安全周期边界维护；不等待长读者，不在过大的 WAL 上启动同步全量维护。 */
  maintainWal(maxWalBytes = 16 * 1024 * 1024) {
    if (this.readOnly || this.inTransaction) throw new Error("WAL maintenance requires an idle research writer");
    if (this.writeFailure) throw this.writeFailure;
    if (!Number.isSafeInteger(maxWalBytes) || maxWalBytes < 0) throw new Error("Invalid WAL maintenance bound");
    const wal = join(this.directory, "run.sqlite-wal"), bytes = existsSync(wal) ? lstatSync(wal).size : 0;
    if (bytes > maxWalBytes) return { skipped: true, reason: "wal_work_bound", bytes };
    try {
      this.db.exec("PRAGMA busy_timeout=0");
      const result = this.db.prepare("PRAGMA wal_checkpoint(PASSIVE)").get() as { busy: number; log: number; checkpointed: number };
      if (!result.busy && result.log === result.checkpointed) this.db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
      return { skipped: false, ...result };
    } catch (error) { throw this.persistenceError(error, "wal_maintenance"); }
    finally { this.db.exec("PRAGMA busy_timeout=2000"); }
  }

  private readCommit(sequence: number): ResearchCommit {
    const row = this.db.prepare("SELECT * FROM commits WHERE sequence=?").get(sequence) as CommitRow | undefined;
    if (!row) throw new Error(`Missing research commit: ${sequence}`);
    this.metrics.rowsRead++;
    const commit = commitFrom(row), { hash, ...content } = commit;
    if (!Number.isSafeInteger(sequence) || digest(content) !== hash || commit.changes.length > 256 || new Set(commit.changes.map(c => `${c.kind}/${c.id}`)).size !== commit.changes.length) throw new Error(`Research commit integrity mismatch: ${sequence}`);
    return commit;
  }
  private decode<T>(row: RecordRow, verifyCommit = true): ResearchRecord<T> {
    this.metrics.rowsRead++;
    const data = JSON.parse(row.data);
    if (row.sha256 !== recordHash(row.kind, row.id, row.revision, data) || canonical(fields(data)) !== canonical([row.problem_id, row.branch_id, row.route_id, row.epoch_id, row.status])) throw new Error(`Research record integrity mismatch: ${row.kind}/${row.id}`);
    if (verifyCommit) {
      const changes = this.pending?.sequence === row.sequence ? this.pending.changes : this.readCommit(row.sequence).changes;
      if (!changes.some(c => c.kind === row.kind && c.id === row.id && c.revision === row.revision && c.sha256 === row.sha256)) throw new Error(`Research record/commit integrity mismatch: ${row.kind}/${row.id}`);
      const version = this.db.prepare("SELECT * FROM record_versions WHERE kind=? AND id=? AND revision=?").get(row.kind, row.id, row.revision) as RecordRow | undefined;
      this.metrics.rowsRead += version ? 1 : 0;
      if (!version || canonical(version) !== canonical(row)) throw new Error(`Research current/history integrity mismatch: ${row.kind}/${row.id}`);
    }
    return { kind: row.kind, id: row.id, revision: row.revision, sequence: row.sequence, sha256: row.sha256, data };
  }
  get<T = any>(kind: RecordKind, id: string): ResearchRecord<T> | null {
    checkKey(kind, id);
    const row = this.db.prepare("SELECT * FROM records WHERE kind=? AND id=?").get(kind, id) as RecordRow | undefined;
    return row ? this.decode<T>(row) : null;
  }
  version<T = any>(kind: RecordKind, id: string, revision: number): ResearchRecord<T> | null {
    checkKey(kind, id); if (!Number.isSafeInteger(revision) || revision < 1) throw new Error("Invalid research reference revision");
    const row = this.db.prepare("SELECT * FROM record_versions WHERE kind=? AND id=? AND revision=?").get(kind, id, revision) as RecordRow | undefined;
    return row ? this.decode<T>(row) : null;
  }
  list<T = any>(query: { kind: RecordKind; problemId?: string; branchId?: string; routeId?: string; epochId?: string; status?: string; limit?: number }): ResearchRecord<T>[] {
    const limit = query.limit ?? 50;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 128 || !RECORD_KINDS.includes(query.kind)) throw new Error("Invalid research query limit/kind");
    const clauses = ["kind=?"], parameters: SQLInputValue[] = [query.kind];
    for (const [key, column] of [["problemId", "problem_id"], ["branchId", "branch_id"], ["routeId", "route_id"], ["epochId", "epoch_id"], ["status", "status"]] as const) if (query[key] !== undefined) { clauses.push(`${column}=?`); parameters.push(query[key]!); }
    const rows = this.db.prepare(`SELECT * FROM records WHERE ${clauses.join(" AND ")} ORDER BY sequence,id LIMIT ?`).all(...parameters, limit) as unknown as RecordRow[];
    return rows.map(row => this.decode<T>(row));
  }
  usage(level: UsageLevel, scope: string): UsageTotals {
    if (!["global", "branch", "epoch"].includes(level) || !validId.test(scope)) throw new Error("Invalid research usage scope");
    const pending = this.pendingUsage?.get(usageRecordId(level, scope)); if (pending) return structuredClone(pending.totals);
    const summary = this.get<{ category: string; level: UsageLevel; scope: string; totals: UsageTotals }>("scope_status", usageRecordId(level, scope));
    const rows = this.db.prepare("SELECT metric,amount FROM usage_totals WHERE level=? AND scope=? ORDER BY metric").all(level, scope) as unknown as { metric: Metric; amount: number }[];
    this.metrics.rowsRead += rows.length;
    if (!summary && !rows.length) return emptyUsage();
    const totals = Object.fromEntries(rows.map(row => [row.metric, row.amount])) as UsageTotals;
    if (!summary || rows.length !== METRICS.length || summary.data.category !== "usage" || summary.data.level !== level || summary.data.scope !== scope || canonical(summary.data.totals) !== canonical(totals)) throw new Error("Research usage aggregate integrity mismatch");
    validateDemand(totals); return totals;
  }
  /** 在一个 WAL 只读事务中读取 head 和必要记录，不复制数据库或遍历全历史。 */
  readView<T>(read: (view: Pick<ResearchStore, "head" | "get" | "version" | "list" | "usage">) => T): T {
    if (this.inTransaction) throw new Error("Nested research read views are forbidden");
    this.db.exec("BEGIN"); this.inTransaction = true;
    try {
      const result = read({ head: this.head.bind(this), get: this.get.bind(this), version: this.version.bind(this), list: this.list.bind(this), usage: this.usage.bind(this) });
      if (result && typeof (result as any).then === "function") throw new Error("Async research read views are forbidden");
      this.db.exec("COMMIT"); return result;
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
    finally { this.inTransaction = false; }
  }
  history<T = any>(query: ResearchHistoryQuery = {}): ResearchHistoryPage<T> {
    return this.readView(view => {
      const limit = query.limit ?? 50;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 128 || query.kind !== undefined && !RECORD_KINDS.includes(query.kind)) throw new Error("Invalid research history query");
      for (const key of ["problemId", "branchId", "routeId", "epochId"] as const) if (query[key] !== undefined && !validId.test(query[key]!)) throw new Error("Invalid research history scope");
      const head = view.head(), filter = { kind: query.kind ?? null, problemId: query.problemId ?? null, branchId: query.branchId ?? null, routeId: query.routeId ?? null, epochId: query.epochId ?? null };
      const queryDigest = digest(filter), cursor = query.cursor ? decodeResearchCursor(query.cursor) : null;
      if (cursor && (cursor.runId !== head.runId || cursor.queryDigest !== queryDigest || cursor.watermark > head.stateVersion)) throw new Error("Research history cursor scope/version mismatch");
      const watermark = cursor?.watermark ?? head.stateVersion, clauses = ["sequence<=?"], params: SQLInputValue[] = [watermark];
      if (cursor) {
        checkKey(cursor.last.kind as RecordKind, cursor.last.id);
        const exists = this.db.prepare("SELECT 1 FROM record_versions WHERE sequence=? AND kind=? AND id=? AND revision=?").get(cursor.last.sequence, cursor.last.kind, cursor.last.id, cursor.last.revision);
        if (!exists) throw new Error("Research history cursor target is missing");
        clauses.push("(sequence,kind,id,revision)>(?,?,?,?)"); params.push(cursor.last.sequence, cursor.last.kind, cursor.last.id, cursor.last.revision);
      }
      for (const [key, column] of [["kind", "kind"], ["problemId", "problem_id"], ["branchId", "branch_id"], ["routeId", "route_id"], ["epochId", "epoch_id"]] as const) if (query[key] !== undefined) { clauses.push(`${column}=?`); params.push(query[key]!); }
      const rows = this.db.prepare(`SELECT * FROM record_versions WHERE ${clauses.join(" AND ")} ORDER BY sequence,kind,id,revision LIMIT ?`).all(...params, limit + 1) as unknown as RecordRow[];
      const more = rows.length > limit, selected = rows.slice(0, limit), records = selected.map(row => this.decode<T>(row));
      const last = records.at(-1);
      const nextCursor = more && last ? encodeResearchCursor({ version: 1, runId: head.runId, watermark, queryDigest, last: { sequence: last.sequence, kind: last.kind, id: last.id, revision: last.revision } }) : null;
      return { schemaVersion: 2 as const, runId: head.runId, stateVersion: watermark, records, nextCursor };
    });
  }
  initialize(head: ResearchHead, initialRecords: { kind: RecordKind; id: string; data: unknown }[] = []) {
    const parsed = parseResearchRecord("ResearchHead", head);
    if (parsed.stateVersion !== 0 || parsed.lastCommitHash !== "0".repeat(64) || Object.values(parsed.counts).some(n => n !== 0)) throw new Error("Invalid initial research head");
    return this.commit("research_created", {}, tx => { for (const record of initialRecords) tx.put(record.kind, record.id, record.data, 0); return null; }, {}, parsed).head;
  }
  transact<T>(type: string, payload: unknown, mutate: (transaction: ResearchTransaction) => T, options: { expectedStateVersion?: number; actionKey?: string; emergencyCheckpoint?: boolean } = {}) {
    return this.commit(type, payload, mutate, options);
  }
  private commit<T>(type: string, payload: unknown, mutate: (transaction: ResearchTransaction) => T, options: { expectedStateVersion?: number; actionKey?: string; emergencyCheckpoint?: boolean }, initial?: ResearchHead): { head: ResearchHead; result: T; duplicate: boolean } {
    if (this.readOnly) throw new Error("Read-only research store");
    if (this.inTransaction) throw new Error("Nested research transactions are forbidden");
    if (this.writeFailure) throw this.writeFailure;
    if (!/^[a-z][a-z0-9_]{0,127}$/.test(type)) throw new Error("Invalid research event type");
    assertJson(payload);
    const cleanPayload = cleanJson(this.sanitize(payload)) as JsonValue;
    this.capacity!.assertAvailable(65536, options.emergencyCheckpoint);
    try { this.db.exec("BEGIN IMMEDIATE"); }
    catch (error) { throw this.persistenceError(error, "begin_transaction"); }
    this.inTransaction = true;
    const transactionToken = Symbol("research-transaction"); this.transactionToken = transactionToken;
    let notification: ResearchCommit | undefined;
    try {
      const saved = this.readHead();
      if (initial && saved) throw new Error("Research run already initialized");
      const before = saved ?? initial; if (!before) throw new Error("Missing research initialization");
      if (saved) this.lastReliableCommit = { stateVersion: saved.stateVersion, lastCommitHash: saved.lastCommitHash };
      const inputDigest = digest({ type, payload: cleanPayload });
      if (options.actionKey) {
        if (!validId.test(options.actionKey)) throw new Error("Invalid research action key");
        const previous = this.db.prepare("SELECT input_digest,result,sequence FROM unique_actions WHERE key=?").get(options.actionKey) as { input_digest: string; result: string; sequence: number } | undefined;
        if (previous) {
          const action = this.readCommit(previous.sequence).action;
          if (!action || action.key !== options.actionKey || action.inputDigest !== previous.input_digest || canonical(action.result) !== previous.result) throw new Error("Research action integrity mismatch");
          if (previous.input_digest !== inputDigest) throw new Error("Research action key payload conflict");
          this.db.exec("ROLLBACK"); return { head: before, result: JSON.parse(previous.result) as T, duplicate: true };
        }
      }
      if (options.expectedStateVersion !== undefined && before.stateVersion !== options.expectedStateVersion) throw new Error("Research state version conflict");
      if (before.stateVersion >= Number.MAX_SAFE_INTEGER) throw new Error("Research sequence capacity exhausted");
      const sequence = before.stateVersion + 1, working = structuredClone(before), changes: RecordChange[] = [], newCounts = { ...before.counts };
      this.pending = { sequence, changes };
      this.pendingUsage = new Map();
      const put = <V>(kind: RecordKind, id: string, value: V, expectedRevision?: number): ResearchRecord<V> => {
        if (this.transactionToken !== transactionToken) throw new Error("Research transaction is closed");
        checkKey(kind, id); assertJson(value);
        if (changes.length >= 256) throw new Error("Research transaction change capacity exceeded");
        if (changes.some(c => c.kind === kind && c.id === id)) throw new Error("Write each research record once per transaction");
        const data = cleanJson(this.sanitize(value));
        if (data && typeof data === "object" && !Array.isArray(data)) {
          const fields = data as Record<string, unknown>;
          if (fields.runId !== undefined && fields.runId !== before.runId || fields.id !== undefined && fields.id !== id) throw new Error("Research record identity/scope mismatch");
        }
        const prior = this.get(kind, id);
        if (expectedRevision !== undefined && (prior?.revision ?? 0) !== expectedRevision) throw new Error(`Research record version conflict: ${kind}/${id}`);
        if (prior && canonical(prior.data) === canonical(data)) return prior as ResearchRecord<V>;
        if (prior && ["problem", "configuration", "authorization"].includes(kind)) throw new Error("Immutable research record cannot be overwritten");
        if (kind === "reservation") {
          validateReservation(data);
          if (data.runId !== before.runId) throw new Error("Reservation run scope mismatch");
          if (prior) {
            validateReservation(prior.data);
            for (const key of ["runId", "branchId", "epochId", "kind", "demand"] as const) if (canonical(prior.data[key]) !== canonical(data[key])) throw new Error("Immutable reservation intent cannot change");
            if (prior.data.status !== "reserved") throw new Error("Settled reservation is immutable");
          }
        }
        const revision = (prior?.revision ?? 0) + 1;
        if (!Number.isSafeInteger(revision)) throw new Error("Research revision capacity exhausted");
        const sha256 = recordHash(kind, id, revision, data), bytes = this.encode(data);
        this.capacity!.assertAvailable(Buffer.byteLength(bytes) * 8 + 65536, options.emergencyCheckpoint);
        const params = [kind, id, revision, sequence, bytes, sha256, ...fields(data)] as SQLInputValue[];
        this.db.prepare("INSERT INTO record_versions VALUES(?,?,?,?,?,?,?,?,?,?,?)").run(...params);
        this.db.prepare("INSERT INTO records VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(kind,id) DO UPDATE SET revision=excluded.revision,sequence=excluded.sequence,data=excluded.data,sha256=excluded.sha256,problem_id=excluded.problem_id,branch_id=excluded.branch_id,route_id=excluded.route_id,epoch_id=excluded.epoch_id,status=excluded.status").run(...params);
        changes.push({ kind, id, revision, sha256 });
        if (!Number.isSafeInteger(++newCounts.revisions)) throw new Error("Research history count capacity exhausted");
        if (kind === "reservation") {
          const reservation = data as ResearchReservation, old = prior?.data as ResearchReservation | undefined;
          this.db.prepare("INSERT INTO reservations VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,data=excluded.data,revision=excluded.revision").run(id, reservation.branchId, reservation.epochId, reservation.status, bytes, revision);
          for (const [level, scope] of reservationScopes(reservation)) {
            const key = usageRecordId(level, scope), current = this.pendingUsage!.get(key) ?? { level, scope, totals: this.usage(level, scope) };
            for (const metric of METRICS) {
              const oldCharge = old ? (old.charged ?? old.demand)[metric] ?? 0 : 0;
              const newCharge = (reservation.charged ?? reservation.demand)[metric] ?? 0;
              current.totals[metric] += newCharge - oldCharge;
              if (!Number.isFinite(current.totals[metric]) || current.totals[metric] < -1e-10 || current.totals[metric] > Number.MAX_SAFE_INTEGER || !["costUsd", "timeMs"].includes(metric) && !Number.isSafeInteger(current.totals[metric])) throw new Error("Research usage capacity exhausted");
              if (current.totals[metric] < 0) current.totals[metric] = 0;
            }
            this.pendingUsage!.set(key, current);
          }
        }
        if (!prior) {
          newCounts.records++;
          const counter = ({ epoch: "epochs", route: "routes", task: "tasks", claim: "claims", evidence: "evidence" } as const)[kind as "epoch" | "route" | "task" | "claim" | "evidence"];
          if (counter) newCounts[counter]++;
        }
        return { kind, id, revision, sequence, sha256, data: structuredClone(data) as V };
      };
      const transaction: ResearchTransaction = {
        head: working, get: this.get.bind(this), put,
        usage: this.usage.bind(this),
        reserve: input => {
          validateDemand(input.demand);
          const reservation: ResearchReservation = { schemaVersion: 1, ...structuredClone(input), runId: before.runId, charged: null, actual: null, status: "reserved", source: "reserved_intent", unknownMetrics: [], breaches: [] };
          put("reservation", input.id, reservation, 0); return structuredClone(reservation);
        },
        settle: (id, actual, source, unknownMetrics = []) => {
          const prior = this.get<ResearchReservation>("reservation", id); if (!prior) throw new Error("Missing research reservation");
          if (prior.data.status !== "reserved") return prior.data;
          if (actual !== null) validateDemand(actual);
          if (unknownMetrics.some(m => !METRICS.includes(m)) || new Set(unknownMetrics).size !== unknownMetrics.length) throw new Error("Invalid unknown research metrics");
          if (actual && unknownMetrics.some(m => actual[m] !== undefined)) throw new Error("Unknown usage cannot be settled as a known number");
          const charged = { ...prior.data.demand, ...(actual ?? {}) };
          const reservation: ResearchReservation = { ...prior.data, charged, actual, source,
            status: actual && !unknownMetrics.length ? "settled" : "unknown", unknownMetrics,
            breaches: METRICS.filter(m => (charged[m] ?? 0) > (prior.data.demand[m] ?? 0) + 1e-10) };
          put("reservation", id, reservation, prior.revision); return structuredClone(reservation);
        },
        link: (fromKind, fromId, relation, toKind, toId) => {
          checkKey(fromKind, fromId); checkKey(toKind, toId);
          if (!validId.test(relation) || fromKind === toKind && fromId === toId || !this.get(fromKind, fromId) || !this.get(toKind, toId)) throw new Error("Invalid research relation");
          const data = { runId: before.runId, fromKind, fromId, relation, toKind, toId }, id = `rel-${digest(data)}`;
          put("relation", id, data);
          this.db.prepare("INSERT OR IGNORE INTO relations VALUES(?,?,?,?,?,?)").run(id, fromKind, fromId, relation, toKind, toId);
          return id;
        },
      };
      const result = mutate(transaction);
      if (result && typeof (result as any).then === "function") throw new Error("Async research transactions are forbidden");
      if (result !== undefined) assertJson(result);
      const publicResult = result === undefined ? result : structuredClone(this.sanitize(result)) as T;
      for (const [id, entry] of this.pendingUsage) {
        put("scope_status", id, { runId: before.runId, category: "usage", ...entry });
        for (const metric of METRICS) this.db.prepare("INSERT INTO usage_totals VALUES(?,?,?,?) ON CONFLICT(level,scope,metric) DO UPDATE SET amount=excluded.amount").run(entry.level, entry.scope, metric, entry.totals[metric]);
      }
      const immutable = (head: ResearchHead) => ({ schemaVersion: head.schemaVersion, runId: head.runId, identity: head.identity, execution: head.execution, rootProblemId: head.rootProblemId, configurationDigest: head.configurationDigest });
      if (canonical(immutable(before)) !== canonical(immutable(working))) throw new Error("Immutable research identity/configuration cannot change");
      working.stateVersion = sequence; working.counts = newCounts; working.lastCommitHash = before.lastCommitHash;
      const sanitized = parseResearchRecord("ResearchHead", this.sanitize(working));
      const action = options.actionKey ? { key: options.actionKey, inputDigest, result: cleanJson(this.sanitize(result ?? null)) as JsonValue } : null;
      const commit = { sequence, previousHash: before.lastCommitHash, type, payload: cleanPayload, changes, headHash: headHash(sanitized), action };
      const hash = digest(commit); sanitized.lastCommitHash = hash;
      this.db.prepare("INSERT INTO commits VALUES(?,?,?,?,?,?,?,?)").run(sequence, commit.previousHash, type, this.encode(cleanPayload), this.encode(changes), commit.headHash, action ? this.encode(action) : null, hash);
      this.db.prepare("INSERT INTO run_head VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET sequence=excluded.sequence,data=excluded.data,sha256=excluded.sha256").run(sequence, this.encode(sanitized), commit.headHash);
      if (action) this.db.prepare("INSERT INTO unique_actions VALUES(?,?,?,?)").run(action.key, action.inputDigest, this.encode(action.result), sequence);
      this.capacity!.assertAvailable(65536, options.emergencyCheckpoint);
      this.db.exec("COMMIT");
      this.lastReliableCommit = { stateVersion: sanitized.stateVersion, lastCommitHash: sanitized.lastCommitHash };
      notification = { ...commit, hash };
      return { head: sanitized, result: publicResult, duplicate: false };
    } catch (error) { try { this.db.exec("ROLLBACK"); } catch { /* SQLITE_FULL 可能已经自动回滚；不覆盖原诊断。 */ } throw this.persistenceError(error, "commit"); }
    finally {
      this.inTransaction = false;
      this.transactionToken = undefined;
      this.pending = undefined;
      this.pendingUsage = undefined;
      if (notification) { try { this.onCommit?.(structuredClone(notification)); } catch { /* 观察者不参与持久化事务。 */ } }
    }
  }
  commits(after = 0, limit = 128): ResearchCommit[] {
    if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 128) throw new Error("Invalid research commit page");
    const rows = this.db.prepare("SELECT * FROM commits WHERE sequence>? ORDER BY sequence LIMIT ?").all(after, limit) as unknown as CommitRow[];
    this.metrics.rowsRead += rows.length;
    return rows.map(row => this.readCommit(row.sequence));
  }
  /** 完整审计显式遍历追加历史；活动派发只验证 head 与实际使用的记录。 */
  audit(options: { signal?: AbortSignal; onProgress?: (progress: { commits: number; records: number }) => void } = {}) {
    if (this.inTransaction) throw new Error("Cannot audit inside a research transaction");
    this.db.exec("BEGIN"); this.inTransaction = true;
    try {
      const integrity = this.db.prepare("PRAGMA integrity_check").get() as Record<string, string>;
      if (Object.values(integrity)[0] !== "ok") throw new Error("Research SQLite integrity check failed");
      const head = this.head(); let sequence = 0, previousHash = "0".repeat(64), revisions = 0, records = 0, relations = 0, actions = 0, reservations = 0;
      const reconstructedUsage = new Map<string, { level: UsageLevel; scope: string; totals: UsageTotals }>();
      for (const row of this.db.prepare("SELECT * FROM commits ORDER BY sequence").iterate() as Iterable<CommitRow>) {
        options.signal?.throwIfAborted();
        const commit = this.readCommit(row.sequence);
        if (commit.sequence !== ++sequence || commit.previousHash !== previousHash) throw new Error(`Research event chain integrity mismatch: ${sequence}`);
        previousHash = commit.hash;
        const versionRows = this.db.prepare("SELECT * FROM record_versions WHERE sequence=? ORDER BY kind,id").all(sequence) as unknown as RecordRow[];
        if (versionRows.length !== commit.changes.length) throw new Error(`Research revision/commit count mismatch: ${sequence}`);
        for (const version of versionRows) {
          this.decode(version, false); revisions++;
          if (!commit.changes.some(c => c.kind === version.kind && c.id === version.id && c.revision === version.revision && c.sha256 === version.sha256)) throw new Error("Research historical revision integrity mismatch");
          const previous = this.db.prepare("SELECT revision FROM record_versions WHERE kind=? AND id=? AND revision<? ORDER BY revision DESC LIMIT 1").get(version.kind, version.id, version.revision) as { revision: number } | undefined;
          if (version.revision !== (previous?.revision ?? 0) + 1) throw new Error("Research revision sequence integrity mismatch");
        }
        if (commit.action) {
          const action = this.db.prepare("SELECT * FROM unique_actions WHERE key=?").get(commit.action.key) as { key: string; input_digest: string; result: string; sequence: number } | undefined;
          if (!action || action.sequence !== sequence || action.input_digest !== commit.action.inputDigest || action.result !== canonical(commit.action.result)) throw new Error("Research action index integrity mismatch");
          actions++;
        }
        if (sequence % 128 === 0) options.onProgress?.({ commits: sequence, records });
      }
      if (sequence !== head.stateVersion || previousHash !== head.lastCommitHash) throw new Error("Research head/history integrity mismatch");
      const counts = { records: 0, revisions, epochs: 0, routes: 0, tasks: 0, claims: 0, evidence: 0 };
      for (const row of this.db.prepare("SELECT * FROM records ORDER BY kind,id").iterate() as Iterable<RecordRow>) {
        options.signal?.throwIfAborted(); this.decode(row); records++; counts.records++;
        const latest = this.db.prepare("SELECT revision FROM record_versions WHERE kind=? AND id=? ORDER BY revision DESC LIMIT 1").get(row.kind, row.id) as { revision: number } | undefined;
        if (latest?.revision !== row.revision) throw new Error("Research record head index integrity mismatch");
        const counter = ({ epoch: "epochs", route: "routes", task: "tasks", claim: "claims", evidence: "evidence" } as const)[row.kind as "epoch" | "route" | "task" | "claim" | "evidence"];
        if (counter) counts[counter]++;
        if (row.kind === "relation") {
          const data = JSON.parse(row.data), relation = this.db.prepare("SELECT * FROM relations WHERE id=?").get(row.id) as { from_kind: string; from_id: string; relation: string; to_kind: string; to_id: string } | undefined;
          if (!relation || relation.from_kind !== data.fromKind || relation.from_id !== data.fromId || relation.relation !== data.relation || relation.to_kind !== data.toKind || relation.to_id !== data.toId || !this.get(data.fromKind, data.fromId) || !this.get(data.toKind, data.toId)) throw new Error("Research relation index integrity mismatch");
          relations++;
        }
        if (row.kind === "artifact") new ArtifactStore(this.directory).verify(JSON.parse(row.data));
        if (row.kind === "reservation") {
          const data = JSON.parse(row.data); validateReservation(data); reservations++;
          const index = this.db.prepare("SELECT * FROM reservations WHERE id=?").get(row.id) as { branch_id: string; epoch_id: string; status: string; data: string; revision: number } | undefined;
          if (!index || index.branch_id !== data.branchId || index.epoch_id !== data.epochId || index.status !== data.status || index.data !== row.data || index.revision !== row.revision) throw new Error("Research reservation index integrity mismatch");
          for (const [level, scope] of reservationScopes(data)) {
            const key = usageRecordId(level, scope), entry = reconstructedUsage.get(key) ?? { level, scope, totals: emptyUsage() };
            for (const metric of METRICS) entry.totals[metric] += (data.charged ?? data.demand)[metric] ?? 0;
            reconstructedUsage.set(key, entry);
          }
        }
      }
      const orphan = this.db.prepare("SELECT 1 FROM record_versions AS v LEFT JOIN records AS r ON r.kind=v.kind AND r.id=v.id WHERE r.id IS NULL LIMIT 1").get();
      if (orphan || canonical(counts) !== canonical(head.counts)) throw new Error("Research record count/head index integrity mismatch");
      const relationCount = (this.db.prepare("SELECT COUNT(*) AS count FROM relations").get() as { count: number }).count;
      const actionCount = (this.db.prepare("SELECT COUNT(*) AS count FROM unique_actions").get() as { count: number }).count;
      if (relations !== relationCount || actions !== actionCount) throw new Error("Research secondary index integrity mismatch");
      if ((this.db.prepare("SELECT COUNT(*) AS count FROM reservations").get() as { count: number }).count !== reservations) throw new Error("Research reservation count integrity mismatch");
      const usageGroups = (this.db.prepare("SELECT COUNT(*) AS count FROM (SELECT level,scope FROM usage_totals GROUP BY level,scope)").get() as { count: number }).count;
      if (usageGroups !== reconstructedUsage.size) throw new Error("Research usage scope integrity mismatch");
      for (const entry of reconstructedUsage.values()) {
        const actual = this.usage(entry.level, entry.scope);
        for (const metric of METRICS) if (Math.abs(actual[metric] - entry.totals[metric]) > 1e-9 * Math.max(1, entry.totals[metric])) throw new Error("Research usage reconstruction integrity mismatch");
      }
      this.db.exec("COMMIT");
      return { schemaVersion: 2 as const, stateVersion: head.stateVersion, commits: sequence, records, revisions, relations, actions, reservations };
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
    finally { this.inTransaction = false; }
  }
  close() { this.db.close(); }
}
