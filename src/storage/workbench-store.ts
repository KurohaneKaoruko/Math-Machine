import { DatabaseSync } from "node:sqlite";
import { existsSync, lstatSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { assertJson, type JsonValue } from "../domain/schemas.js";
import { canonical, digest } from "./store.js";
import { redactor } from "./redaction.js";
import { parseWorkbenchRecord, WorkbenchSchemas, type LeanVerification, type ResearchCitation, type ResearchDocument, type ResearchDocumentVersion, type ResearchEvidence, type ResearchPlan, type ResearchWorkspace, type WorkbenchSession } from "../research/workbench-schemas.js";

export type WorkbenchMessageRole = "user" | "assistant" | "tool";
export interface WorkbenchMessage { id: string; sessionId: string; sequence: number; role: WorkbenchMessageRole; text: string; details: JsonValue | null; createdAt: string }
export interface WorkbenchEvent { sequence: number; type: string; payload: JsonValue; previousHash: string; hash: string }
export interface ChatProviderProfile {
  id: string; name: string; api: string; baseUrl: string; models: string[]; defaultModel: string | null;
  requiresKey: boolean; maxOutputTokens: number; createdAt: string; updatedAt: string;
}

const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const MAX_TEXT = 100_000;
const DEFAULT_LIMITS = {
  maxWorkspaces: 256, maxSessions: 1024, maxMessagesPerSession: 4096, maxPlansPerWorkspace: 128,
  maxTasksPerWorkspace: 256, maxCitationsPerWorkspace: 4096, maxEvidencePerWorkspace: 4096,
  maxLeanChecksPerWorkspace: 4096, maxDocumentsPerWorkspace: 1024, maxVersionsPerDocument: 1024,
  maxEvents: 250_000, maxRecordBytes: 16 * 1024 * 1024, maxEventBytes: 1024 * 1024, maxDatabaseBytes: 512 * 1024 * 1024,
} as const;
export type WorkbenchStoreLimits = Partial<{ [K in keyof typeof DEFAULT_LIMITS]: number }>;
export interface WorkbenchStoreOptions { sanitize?: (value: unknown) => unknown; limits?: WorkbenchStoreLimits }

function checkId(value: string, name: string) { if (!ID.test(value)) throw new Error(`Invalid ${name}`); }
function now() { return new Date().toISOString(); }
function cleanText(value: string, sanitize: (value: unknown) => unknown) {
  if (typeof value !== "string" || !value.trim() || value.length > MAX_TEXT) throw new Error("Workbench message text is invalid");
  const clean = sanitize(value);
  if (typeof clean !== "string") throw new Error("Workbench message text is invalid");
  return clean;
}

export class WorkbenchStore {
  readonly db: DatabaseSync;
  readonly sanitize: (value: unknown) => any;
  readonly limits: Readonly<{ [K in keyof typeof DEFAULT_LIMITS]: number }>;
  private inTransaction = false;
  private readonly secretRefs = new Map<string, number>();

  constructor(readonly directory: string, options: WorkbenchStoreOptions = {}) {
    const configuredSanitize = options.sanitize;
    this.sanitize = (value: unknown) => redactor([...this.secretRefs.keys()], process.env, { truncatePublicText: false })(configuredSanitize ? configuredSanitize(value) : value);
    this.limits = { ...DEFAULT_LIMITS, ...options.limits };
    for (const [name, value] of Object.entries(this.limits)) if (!Number.isSafeInteger(value) || value < 1) throw new Error(`Invalid workbench limit: ${name}`);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (lstatSync(directory).isSymbolicLink()) throw new Error("Symlink workbench directory is forbidden");
    const path = join(directory, "workbench.sqlite");
    if (existsSync(path) && lstatSync(path).isSymbolicLink()) throw new Error("Symlink workbench database is forbidden");
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA busy_timeout=2000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL");
    const version = (this.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
    if (version === 0) this.db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE workbench_meta (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, last_hash TEXT NOT NULL);
      INSERT INTO workbench_meta VALUES(1,0,'${"0".repeat(64)}');
      CREATE TABLE workspaces (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE sessions (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE messages (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, sequence INTEGER NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, details TEXT, created_at TEXT NOT NULL, UNIQUE(session_id,sequence));
      CREATE TABLE citations (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE evidence (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE events (sequence INTEGER PRIMARY KEY, type TEXT NOT NULL, payload TEXT NOT NULL, previous_hash TEXT NOT NULL, hash TEXT NOT NULL);
      CREATE INDEX sessions_workspace ON sessions(workspace_id,id);
      CREATE INDEX messages_session ON messages(session_id,sequence);
      CREATE INDEX citations_workspace ON citations(workspace_id,id);
      CREATE INDEX evidence_workspace ON evidence(workspace_id,id);
      CREATE TABLE plans (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX plans_workspace ON plans(workspace_id,id);
      CREATE TABLE tasks (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, plan_id TEXT, data TEXT NOT NULL);
      CREATE INDEX tasks_workspace ON tasks(workspace_id,id);
      CREATE TABLE lean_checks (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX lean_checks_workspace ON lean_checks(workspace_id,id);
      CREATE TABLE documents (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX documents_workspace ON documents(workspace_id,id);
      CREATE TABLE document_versions (id TEXT PRIMARY KEY, document_id TEXT NOT NULL, version INTEGER NOT NULL, data TEXT NOT NULL, UNIQUE(document_id,version));
      CREATE INDEX document_versions_document ON document_versions(document_id,version);
       CREATE TABLE chat_providers (id TEXT PRIMARY KEY, data TEXT NOT NULL);
       PRAGMA user_version=6;
       COMMIT;`);
    else if (version === 1) {
      this.db.exec("BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS plans (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, data TEXT NOT NULL); CREATE INDEX IF NOT EXISTS plans_workspace ON plans(workspace_id,id); CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, plan_id TEXT, data TEXT NOT NULL); CREATE INDEX IF NOT EXISTS tasks_workspace ON tasks(workspace_id,id); CREATE TABLE IF NOT EXISTS lean_checks (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, data TEXT NOT NULL); CREATE INDEX IF NOT EXISTS lean_checks_workspace ON lean_checks(workspace_id,id); CREATE TABLE IF NOT EXISTS documents (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, data TEXT NOT NULL); CREATE INDEX IF NOT EXISTS documents_workspace ON documents(workspace_id,id); CREATE TABLE IF NOT EXISTS document_versions (id TEXT PRIMARY KEY, document_id TEXT NOT NULL, version INTEGER NOT NULL, data TEXT NOT NULL, UNIQUE(document_id,version)); CREATE INDEX IF NOT EXISTS document_versions_document ON document_versions(document_id,version); CREATE TABLE IF NOT EXISTS evidence (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, data TEXT NOT NULL); CREATE INDEX IF NOT EXISTS evidence_workspace ON evidence(workspace_id,id); CREATE TABLE chat_providers (id TEXT PRIMARY KEY, data TEXT NOT NULL); PRAGMA user_version=6; COMMIT;");
    } else if (version === 2) {
      this.db.exec("BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS lean_checks (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, data TEXT NOT NULL); CREATE INDEX IF NOT EXISTS lean_checks_workspace ON lean_checks(workspace_id,id); CREATE TABLE IF NOT EXISTS documents (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, data TEXT NOT NULL); CREATE INDEX IF NOT EXISTS documents_workspace ON documents(workspace_id,id); CREATE TABLE IF NOT EXISTS document_versions (id TEXT PRIMARY KEY, document_id TEXT NOT NULL, version INTEGER NOT NULL, data TEXT NOT NULL, UNIQUE(document_id,version)); CREATE INDEX IF NOT EXISTS document_versions_document ON document_versions(document_id,version); CREATE TABLE IF NOT EXISTS evidence (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, data TEXT NOT NULL); CREATE INDEX IF NOT EXISTS evidence_workspace ON evidence(workspace_id,id); CREATE TABLE chat_providers (id TEXT PRIMARY KEY, data TEXT NOT NULL); PRAGMA user_version=6; COMMIT;");
    } else if (version === 3) {
      this.db.exec("BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS documents (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, data TEXT NOT NULL); CREATE INDEX IF NOT EXISTS documents_workspace ON documents(workspace_id,id); CREATE TABLE IF NOT EXISTS document_versions (id TEXT PRIMARY KEY, document_id TEXT NOT NULL, version INTEGER NOT NULL, data TEXT NOT NULL, UNIQUE(document_id,version)); CREATE INDEX IF NOT EXISTS document_versions_document ON document_versions(document_id,version); CREATE TABLE IF NOT EXISTS evidence (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, data TEXT NOT NULL); CREATE INDEX IF NOT EXISTS evidence_workspace ON evidence(workspace_id,id); CREATE TABLE chat_providers (id TEXT PRIMARY KEY, data TEXT NOT NULL); PRAGMA user_version=6; COMMIT;");
    } else if (version === 4) {
      this.db.exec("BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS evidence (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, data TEXT NOT NULL); CREATE INDEX IF NOT EXISTS evidence_workspace ON evidence(workspace_id,id); CREATE TABLE chat_providers (id TEXT PRIMARY KEY, data TEXT NOT NULL); PRAGMA user_version=6; COMMIT;");
    } else if (version === 5) {
      this.db.exec("BEGIN IMMEDIATE; CREATE TABLE chat_providers (id TEXT PRIMARY KEY, data TEXT NOT NULL); PRAGMA user_version=6; COMMIT;");
    } else if (version !== 6) throw new Error("Incompatible workbench storage schema");
  }

  createWorkspace(input: { id?: string; title: string; goal: string; budget?: ResearchWorkspace["budget"] }) {
    const time = now(), workspace: ResearchWorkspace = {
      schemaVersion: 1, id: input.id ?? `workspace-${randomUUID()}`, title: input.title, goal: input.goal, createdAt: time, updatedAt: time,
      status: "draft", planVersion: 1, planIds: [], taskIds: [], evidenceIds: [], documentIds: [], citationIds: [],
      budget: input.budget ?? { maxTasks: 32, maxConcurrent: 4, maxTurnsPerTask: 16, maxTimeMs: 4 * 60 * 60 * 1000 }, stopReason: null,
    };
    const parsed = this.parseRecord("ResearchWorkspace", workspace); checkId(parsed.id, "workspace id");
    this.write("workspace_created", { workspaceId: workspace.id }, () => {
      this.ensureCapacity("SELECT COUNT(*) AS count FROM workspaces", this.limits.maxWorkspaces);
      this.db.prepare("INSERT INTO workspaces VALUES(?,?)").run(parsed.id, canonical(parsed));
    });
    return structuredClone(parsed);
  }

  getWorkspace(id: string) {
    checkId(id, "workspace id");
    const row = this.db.prepare("SELECT data FROM workspaces WHERE id=?").get(id) as { data: string } | undefined;
    return row ? this.parseRecord("ResearchWorkspace", JSON.parse(row.data)) : null;
  }

  createSession(input: { id?: string; workspaceId: string; model: string; provider: string }) {
    const workspace = this.getWorkspace(input.workspaceId);
    if (!workspace) throw new Error("Workbench workspace not found");
    const time = now(), session: WorkbenchSession = {
      schemaVersion: 1, id: input.id ?? `session-${randomUUID()}`, workspaceId: input.workspaceId, createdAt: time, updatedAt: time,
      model: input.model, provider: input.provider, messageCount: 0, active: false, verificationState: "unverified", citationIds: [],
    };
    const parsed = this.parseRecord("WorkbenchSession", session); checkId(parsed.id, "session id");
    this.write("session_created", { sessionId: parsed.id, workspaceId: input.workspaceId }, () => {
      this.ensureCapacity("SELECT COUNT(*) AS count FROM sessions", this.limits.maxSessions);
      this.db.prepare("INSERT INTO sessions VALUES(?,?,?)").run(parsed.id, parsed.workspaceId, canonical(parsed));
    });
    return structuredClone(parsed);
  }

  getSession(id: string) {
    checkId(id, "session id");
    const row = this.db.prepare("SELECT data FROM sessions WHERE id=?").get(id) as { data: string } | undefined;
    return row ? this.parseRecord("WorkbenchSession", JSON.parse(row.data)) : null;
  }

  listSessions(workspaceId?: string, limit = 64) {
    if (workspaceId !== undefined) checkId(workspaceId, "workspace id");
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 128) throw new Error("Invalid session list limit");
    const rows = workspaceId === undefined
      ? this.db.prepare("SELECT data FROM sessions ORDER BY id LIMIT ?").all(limit)
      : this.db.prepare("SELECT data FROM sessions WHERE workspace_id=? ORDER BY id LIMIT ?").all(workspaceId, limit);
    return (rows as { data: string }[]).map(row => this.parseRecord("WorkbenchSession", JSON.parse(row.data)));
  }

  saveChatProvider(input: ChatProviderProfile) {
    const profile = this.validateChatProviderProfile(input), existing = this.getChatProvider(profile.id);
    this.write(existing ? "chat_provider_updated" : "chat_provider_added", { providerId: profile.id, api: profile.api, modelCount: profile.models.length }, () => {
      this.db.prepare("INSERT INTO chat_providers VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data").run(profile.id, canonical(profile));
    });
    return structuredClone(profile);
  }

  getChatProvider(id: string): ChatProviderProfile | null {
    checkId(id, "chat provider id");
    const row = this.db.prepare("SELECT data FROM chat_providers WHERE id=?").get(id) as { data: string } | undefined;
    return row ? this.validateChatProviderProfile(JSON.parse(row.data)) : null;
  }

  listChatProviders(): ChatProviderProfile[] {
    return (this.db.prepare("SELECT data FROM chat_providers ORDER BY id").all() as { data: string }[])
      .map(row => this.validateChatProviderProfile(JSON.parse(row.data)))
      .sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
  }

  deleteChatProvider(id: string) {
    const profile = this.getChatProvider(id); if (!profile) return false;
    this.write("chat_provider_deleted", { providerId: id }, () => { this.db.prepare("DELETE FROM chat_providers WHERE id=?").run(id); });
    return true;
  }

  setSessionActive(id: string, active: boolean) {
    const session = this.requireSession(id), next = { ...session, active, updatedAt: now() };
    this.updateSession(next, "session_activity"); return next;
  }

  setSessionModel(id: string, model: string, provider: string) {
    const session = this.requireSession(id), next = this.parseRecord("WorkbenchSession", { ...session, model, provider, updatedAt: now() });
    this.updateSession(next, "session_model_changed"); return next;
  }

  setSessionWorkingDirectory(id: string, workingDirectory: string, allowWorkspaceWrites: boolean) {
    const session = this.requireSession(id), next = this.parseRecord("WorkbenchSession", { ...session, workingDirectory, allowWorkspaceWrites, updatedAt: now() });
    this.updateSession(next, "session_working_directory_changed"); return next;
  }

  deleteSession(id: string) {
    this.requireSession(id);
    this.write("session_deleted", { sessionId: id }, () => {
      this.db.prepare("DELETE FROM messages WHERE session_id=?").run(id);
      this.db.prepare("DELETE FROM sessions WHERE id=?").run(id);
    });
  }

  appendMessage(sessionId: string, input: { role: WorkbenchMessageRole; text: string; details?: JsonValue | null }) {
    const session = this.requireSession(sessionId);
    if (!["user", "assistant", "tool"].includes(input.role)) throw new Error("Invalid workbench message role");
    if (session.messageCount >= this.limits.maxMessagesPerSession) throw new Error("Workbench session message capacity reached");
    const text = cleanText(input.text, this.sanitize), details = input.details === undefined || input.details === null ? null : this.cleanJson(input.details);
    const message: WorkbenchMessage = { id: `message-${randomUUID()}`, sessionId, sequence: session.messageCount + 1, role: input.role, text, details, createdAt: now() };
    const next = { ...session, messageCount: message.sequence, updatedAt: message.createdAt };
    this.write("message_appended", { messageId: message.id, sessionId, role: message.role }, () => {
      this.db.prepare("INSERT INTO messages VALUES(?,?,?,?,?,?,?)").run(message.id, sessionId, message.sequence, message.role, message.text, message.details === null ? null : canonical(message.details), message.createdAt);
      this.db.prepare("UPDATE sessions SET data=? WHERE id=?").run(canonical(next), sessionId);
    });
    return structuredClone(message);
  }

  listMessages(sessionId: string) {
    this.requireSession(sessionId);
    return (this.db.prepare("SELECT * FROM messages WHERE session_id=? ORDER BY sequence").all(sessionId) as any[]).map(row => ({ id: row.id, sessionId: row.session_id, sequence: row.sequence, role: row.role, text: row.text, details: row.details ? JSON.parse(row.details) : null, createdAt: row.created_at } satisfies WorkbenchMessage));
  }

  lastUserMessage(sessionId: string): string | null {
    this.requireSession(sessionId);
    const row = this.db.prepare("SELECT text FROM messages WHERE session_id=? AND role='user' ORDER BY sequence DESC LIMIT 1").get(sessionId) as { text: string } | undefined;
    return row?.text ?? null;
  }

  firstUserMessage(sessionId: string): string | null {
    this.requireSession(sessionId);
    const row = this.db.prepare("SELECT text FROM messages WHERE session_id=? AND role='user' ORDER BY sequence LIMIT 1").get(sessionId) as { text: string } | undefined;
    return row?.text ?? null;
  }

  upsertCitation(workspaceId: string, citation: ResearchCitation) {
    const workspace = this.getWorkspace(workspaceId);
    if (!workspace) throw new Error("Citation workspace mismatch");
    const parsed = this.parseRecord("ResearchCitation", citation), existingWorkspace = this.getCitationWorkspaceId(parsed.id);
    if (existingWorkspace && existingWorkspace !== workspaceId) throw new Error("Citation belongs to another workspace");
    const next = workspace.citationIds.includes(parsed.id) ? workspace.citationIds : [...workspace.citationIds, parsed.id];
    const updated = { ...workspace, citationIds: next, updatedAt: now() };
    this.write("citation_saved", { citationId: parsed.id, workspaceId }, () => {
      if (!existingWorkspace) this.ensureCapacity("SELECT COUNT(*) AS count FROM citations WHERE workspace_id=?", this.limits.maxCitationsPerWorkspace, workspaceId);
      this.parseRecord("ResearchWorkspace", updated);
      this.db.prepare("INSERT INTO citations VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data").run(parsed.id, workspaceId, canonical(parsed));
      this.db.prepare("UPDATE workspaces SET data=? WHERE id=?").run(canonical(updated), workspaceId);
    });
    return structuredClone(parsed);
  }

  getCitation(id: string) {
    checkId(id, "citation id");
    const row = this.db.prepare("SELECT data FROM citations WHERE id=?").get(id) as { data: string } | undefined;
    return row ? this.parseRecord("ResearchCitation", JSON.parse(row.data)) : null;
  }

  getCitationWorkspaceId(id: string) {
    checkId(id, "citation id");
    const row = this.db.prepare("SELECT workspace_id FROM citations WHERE id=?").get(id) as { workspace_id: string } | undefined;
    return row?.workspace_id ?? null;
  }

  listCitations(workspaceId: string, limit = 256) {
    checkId(workspaceId, "workspace id");
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 4096) throw new Error("Invalid citation list limit");
    return (this.db.prepare("SELECT data FROM citations WHERE workspace_id=? ORDER BY id LIMIT ?").all(workspaceId, limit) as { data: string }[]).map(row => this.parseRecord("ResearchCitation", JSON.parse(row.data)));
  }

  saveEvidence(evidence: ResearchEvidence, eventType = "evidence_saved") {
    const workspace = this.getWorkspace(evidence.workspaceId); if (!workspace) throw new Error("Evidence workspace not found");
    const parsed = this.parseRecord("ResearchEvidence", evidence), previous = this.getEvidence(parsed.id);
    if (previous && previous.workspaceId !== parsed.workspaceId) throw new Error("Evidence belongs to another workspace");
    this.write(eventType, { evidenceId: parsed.id, workspaceId: parsed.workspaceId, inputDigest: parsed.inputDigest, verificationState: parsed.verificationState }, () => {
      if (!previous) this.ensureCapacity("SELECT COUNT(*) AS count FROM evidence WHERE workspace_id=?", this.limits.maxEvidencePerWorkspace, parsed.workspaceId);
      const evidenceIds = workspace.evidenceIds.includes(parsed.id) ? workspace.evidenceIds : [...workspace.evidenceIds, parsed.id];
      const updated = this.parseRecord("ResearchWorkspace", { ...workspace, evidenceIds, updatedAt: parsed.createdAt });
      this.db.prepare("INSERT INTO evidence VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET workspace_id=excluded.workspace_id,data=excluded.data").run(parsed.id, parsed.workspaceId, canonical(parsed));
      this.db.prepare("UPDATE workspaces SET data=? WHERE id=?").run(canonical(updated), workspace.id);
    });
    return structuredClone(parsed);
  }

  getEvidence(id: string) {
    checkId(id, "evidence id"); const row = this.db.prepare("SELECT data FROM evidence WHERE id=?").get(id) as { data: string } | undefined;
    return row ? this.parseRecord("ResearchEvidence", JSON.parse(row.data)) : null;
  }

  listEvidence(workspaceId: string, limit = 1024) {
    checkId(workspaceId, "workspace id"); if (!Number.isSafeInteger(limit) || limit < 1 || limit > 4096) throw new Error("Invalid evidence list limit");
    return (this.db.prepare("SELECT data FROM evidence WHERE workspace_id=? ORDER BY id LIMIT ?").all(workspaceId, limit) as { data: string }[]).map(row => this.parseRecord("ResearchEvidence", JSON.parse(row.data)));
  }

  markEvidenceStale(id: string, reason = "evidence_input_changed") {
    const evidence = this.getEvidence(id); if (!evidence) throw new Error("Evidence not found");
    if (evidence.verificationState === "stale") return evidence;
    return this.saveEvidence({ ...evidence, verificationState: "stale", result: { ...(evidence.result && typeof evidence.result === "object" && !Array.isArray(evidence.result) ? evidence.result : {}), staleReason: reason } }, "evidence_stale");
  }

  replaceEvidence(previousId: string, next: ResearchEvidence, reason = "evidence_input_changed") {
    const previous = this.getEvidence(previousId); if (!previous) throw new Error("Previous evidence not found");
    if (previous.workspaceId !== next.workspaceId) throw new Error("Evidence workspace mismatch");
    this.markEvidenceStale(previousId, reason);
    return this.saveEvidence(next, "evidence_replaced");
  }

  savePlan(plan: ResearchPlan, eventType = "plan_saved") {
    const workspace = this.getWorkspace(plan.workspaceId);
    if (!workspace) throw new Error("Plan workspace not found");
    const parsed = this.parseRecord("ResearchPlan", plan), previous = this.getPlan(parsed.id);
    if (previous && previous.workspaceId !== parsed.workspaceId) throw new Error("Plan belongs to another workspace");
    this.write(eventType, { planId: parsed.id, workspaceId: parsed.workspaceId, version: parsed.version, status: parsed.status }, () => {
      if (!previous) this.ensureCapacity("SELECT COUNT(*) AS count FROM plans WHERE workspace_id=?", this.limits.maxPlansPerWorkspace, parsed.workspaceId);
      this.db.prepare("INSERT INTO plans VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET workspace_id=excluded.workspace_id,data=excluded.data").run(parsed.id, parsed.workspaceId, canonical(parsed));
      const planIds = (workspace as ResearchWorkspace & { planIds?: string[] }).planIds ?? [];
      const updated = this.parseRecord("ResearchWorkspace", { ...workspace, planIds: planIds.includes(parsed.id) ? planIds : [...planIds, parsed.id], planVersion: parsed.version, updatedAt: parsed.updatedAt });
      this.db.prepare("UPDATE workspaces SET data=? WHERE id=?").run(canonical(updated), workspace.id);
    });
    return structuredClone(parsed);
  }

  getPlan(id: string) {
    checkId(id, "plan id");
    const row = this.db.prepare("SELECT data FROM plans WHERE id=?").get(id) as { data: string } | undefined;
    return row ? this.parseRecord("ResearchPlan", JSON.parse(row.data)) : null;
  }

  listPlans(workspaceId: string) {
    checkId(workspaceId, "workspace id");
    return (this.db.prepare("SELECT data FROM plans WHERE workspace_id=? ORDER BY id").all(workspaceId) as { data: string }[]).map(row => this.parseRecord("ResearchPlan", JSON.parse(row.data)));
  }

  saveTask(task: import("../research/workbench-schemas.js").ResearchTask, eventType = "task_saved") {
    const workspace = this.getWorkspace(task.workspaceId);
    if (!workspace) throw new Error("Task workspace not found");
    const parsed = this.parseRecord("ResearchTask", task), previous = this.getTask(parsed.id);
    if (previous && previous.workspaceId !== parsed.workspaceId) throw new Error("Task belongs to another workspace");
    this.write(eventType, { taskId: parsed.id, workspaceId: parsed.workspaceId, status: parsed.status }, () => {
      if (!previous) this.ensureCapacity("SELECT COUNT(*) AS count FROM tasks WHERE workspace_id=?", this.limits.maxTasksPerWorkspace, parsed.workspaceId);
      this.db.prepare("INSERT INTO tasks VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET workspace_id=excluded.workspace_id,plan_id=excluded.plan_id,data=excluded.data").run(parsed.id, parsed.workspaceId, parsed.planId ?? null, canonical(parsed));
      const updated = this.parseRecord("ResearchWorkspace", { ...workspace, taskIds: workspace.taskIds.includes(parsed.id) ? workspace.taskIds : [...workspace.taskIds, parsed.id], updatedAt: parsed.updatedAt });
      this.db.prepare("UPDATE workspaces SET data=? WHERE id=?").run(canonical(updated), workspace.id);
    });
    return structuredClone(parsed);
  }

  getTask(id: string) {
    checkId(id, "task id");
    const row = this.db.prepare("SELECT data FROM tasks WHERE id=?").get(id) as { data: string } | undefined;
    return row ? this.parseRecord("ResearchTask", JSON.parse(row.data)) : null;
  }

  listTasks(workspaceId: string, planId?: string) {
    checkId(workspaceId, "workspace id");
    const rows = planId === undefined
      ? this.db.prepare("SELECT data FROM tasks WHERE workspace_id=? ORDER BY id").all(workspaceId)
      : this.db.prepare("SELECT data FROM tasks WHERE workspace_id=? AND plan_id=? ORDER BY id").all(workspaceId, planId);
    return (rows as { data: string }[]).map(row => this.parseRecord("ResearchTask", JSON.parse(row.data)));
  }

  saveLeanVerification(result: LeanVerification, eventType = "lean_check_saved") {
    const workspace = this.getWorkspace(result.workspaceId);
    if (!workspace) throw new Error("Lean check workspace not found");
    const parsed = this.parseRecord("LeanVerification", result), previous = this.getLeanVerification(parsed.id);
    if (previous && previous.workspaceId !== parsed.workspaceId) throw new Error("Lean verification belongs to another workspace");
    this.write(eventType, { checkId: parsed.id, workspaceId: parsed.workspaceId, status: parsed.status, validity: parsed.validity, inputDigest: parsed.inputDigest }, () => {
      if (!previous) this.ensureCapacity("SELECT COUNT(*) AS count FROM lean_checks WHERE workspace_id=?", this.limits.maxLeanChecksPerWorkspace, parsed.workspaceId);
      const currentRows = this.db.prepare("SELECT id,data FROM lean_checks WHERE workspace_id=?").all(parsed.workspaceId) as { id: string; data: string }[];
      for (const row of currentRows) {
        const existing = this.parseRecord("LeanVerification", JSON.parse(row.data));
        const sameSubject = existing.command === parsed.command && existing.entryFile === parsed.entryFile && existing.target === parsed.target;
        if (!sameSubject || existing.validity !== "current") continue;
        const nextValidity = existing.inputDigest === parsed.inputDigest && existing.projectVersion === parsed.projectVersion ? "historical" : "stale";
        const updated = this.parseRecord("LeanVerification", { ...existing, validity: nextValidity, updatedAt: parsed.updatedAt });
        this.db.prepare("UPDATE lean_checks SET data=? WHERE id=?").run(canonical(updated), existing.id);
      }
      this.db.prepare("INSERT INTO lean_checks VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET workspace_id=excluded.workspace_id,data=excluded.data").run(parsed.id, parsed.workspaceId, canonical(parsed));
    });
    return structuredClone(parsed);
  }

  getLeanVerification(id: string) {
    checkId(id, "Lean check id");
    const row = this.db.prepare("SELECT data FROM lean_checks WHERE id=?").get(id) as { data: string } | undefined;
    return row ? this.parseRecord("LeanVerification", JSON.parse(row.data)) : null;
  }

  listLeanVerifications(workspaceId: string, limit = 128) {
    checkId(workspaceId, "workspace id");
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 4096) throw new Error("Invalid Lean check list limit");
    return (this.db.prepare("SELECT data FROM lean_checks WHERE workspace_id=? ORDER BY id LIMIT ?").all(workspaceId, limit) as { data: string }[]).map(row => this.parseRecord("LeanVerification", JSON.parse(row.data)));
  }

  createDocument(input: { id?: string; workspaceId: string; sessionId?: string | null; title: string; author?: string; body: string; sections?: ResearchDocumentVersion["sections"]; evidenceIds?: string[]; citationIds?: string[] }) {
    const workspace = this.getWorkspace(input.workspaceId); if (!workspace) throw new Error("Document workspace not found");
    const time = now(), id = input.id ?? `document-${randomUUID()}`, versionId = `document-version-${randomUUID()}`;
    const document = this.parseRecord("ResearchDocument", { schemaVersion: 1, id, workspaceId: input.workspaceId, sessionId: input.sessionId ?? null, title: input.title, author: input.author ?? "user", version: 1, versionIds: [versionId], status: "draft", createdAt: time, updatedAt: time, verificationState: "unverified" });
    const version = this.parseRecord("ResearchDocumentVersion", { schemaVersion: 1, id: versionId, documentId: id, version: 1, author: input.author ?? "user", body: input.body, ...(input.sections ? { sections: input.sections } : {}), createdAt: time, evidenceIds: input.evidenceIds ?? [], citationIds: input.citationIds ?? [], verificationState: "unverified" });
    checkId(id, "document id");
    this.write("document_created", { documentId: id, workspaceId: input.workspaceId, version: 1 }, () => {
      this.ensureCapacity("SELECT COUNT(*) AS count FROM documents WHERE workspace_id=?", this.limits.maxDocumentsPerWorkspace, input.workspaceId);
      this.parseRecord("ResearchWorkspace", { ...workspace, documentIds: workspace.documentIds.includes(id) ? workspace.documentIds : [...workspace.documentIds, id], updatedAt: time });
      this.db.prepare("INSERT INTO documents VALUES(?,?,?)").run(id, input.workspaceId, canonical(document));
      this.db.prepare("INSERT INTO document_versions VALUES(?,?,?,?)").run(versionId, id, 1, canonical(version));
      const updated = { ...workspace, documentIds: workspace.documentIds.includes(id) ? workspace.documentIds : [...workspace.documentIds, id], updatedAt: time };
      this.db.prepare("UPDATE workspaces SET data=? WHERE id=?").run(canonical(updated), workspace.id);
    });
    return { document: structuredClone(document), version: structuredClone(version) };
  }

  getDocument(id: string) {
    checkId(id, "document id"); const row = this.db.prepare("SELECT data FROM documents WHERE id=?").get(id) as { data: string } | undefined;
    return row ? this.parseRecord("ResearchDocument", JSON.parse(row.data)) : null;
  }

  listDocuments(workspaceId: string, limit = 128) {
    checkId(workspaceId, "workspace id"); if (!Number.isSafeInteger(limit) || limit < 1 || limit > 4096) throw new Error("Invalid document list limit");
    return (this.db.prepare("SELECT data FROM documents WHERE workspace_id=? ORDER BY id LIMIT ?").all(workspaceId, limit) as { data: string }[]).map(row => this.parseRecord("ResearchDocument", JSON.parse(row.data)));
  }

  getDocumentVersion(documentId: string, version = 0) {
    checkId(documentId, "document id"); const row = version > 0
      ? this.db.prepare("SELECT data FROM document_versions WHERE document_id=? AND version=?").get(documentId, version)
      : this.db.prepare("SELECT data FROM document_versions WHERE document_id=? ORDER BY version DESC LIMIT 1").get(documentId);
    return row ? this.parseRecord("ResearchDocumentVersion", JSON.parse((row as { data: string }).data)) : null;
  }

  listDocumentVersions(documentId: string) {
    checkId(documentId, "document id"); return (this.db.prepare("SELECT data FROM document_versions WHERE document_id=? ORDER BY version").all(documentId) as { data: string }[]).map(row => this.parseRecord("ResearchDocumentVersion", JSON.parse(row.data)));
  }

  listDocumentVersionSummaries(documentId: string, limit = 64) {
    checkId(documentId, "document id");
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1024) throw new Error("Invalid document version list limit");
    const total = (this.db.prepare("SELECT COUNT(*) AS count FROM document_versions WHERE document_id=?").get(documentId) as { count: number }).count;
    const rows = this.db.prepare("SELECT data FROM document_versions WHERE document_id=? ORDER BY version DESC LIMIT ?").all(documentId, limit) as { data: string }[];
    const versions = rows.map(row => { const item = this.parseRecord("ResearchDocumentVersion", JSON.parse(row.data)); return { version: item.version, author: item.author, createdAt: item.createdAt, verificationState: item.verificationState }; });
    return { versions, total, truncated: total > limit };
  }

  reviseDocument(documentId: string, expectedVersion: number, input: { body: string; title?: string; author?: string; sections?: ResearchDocumentVersion["sections"]; evidenceIds?: string[]; citationIds?: string[]; verificationState?: ResearchDocumentVersion["verificationState"] }) {
    const document = this.getDocument(documentId); if (!document) throw new Error("Research document not found");
    if (document.version !== expectedVersion) throw new Error("研究文档版本已变化");
    const time = now(), versionId = `document-version-${randomUUID()}`, nextVersion = document.version + 1;
    const previous = this.getDocumentVersion(documentId);
    const version = this.parseRecord("ResearchDocumentVersion", { schemaVersion: 1, id: versionId, documentId, version: nextVersion, author: input.author ?? document.author, body: input.body, ...(input.sections ? { sections: input.sections } : previous?.sections ? { sections: previous.sections } : {}), createdAt: time, evidenceIds: input.evidenceIds ?? [], citationIds: input.citationIds ?? [], verificationState: input.verificationState ?? "unverified" });
    const next = this.parseRecord("ResearchDocument", { ...document, title: input.title ?? document.title, author: input.author ?? document.author, version: nextVersion, versionIds: [...document.versionIds, versionId], updatedAt: time, verificationState: version.verificationState });
    this.write("document_revised", { documentId, version: nextVersion }, () => {
      this.ensureCapacity("SELECT COUNT(*) AS count FROM document_versions WHERE document_id=?", this.limits.maxVersionsPerDocument, documentId);
      this.db.prepare("INSERT INTO document_versions VALUES(?,?,?,?)").run(versionId, documentId, nextVersion, canonical(version)); this.db.prepare("UPDATE documents SET data=? WHERE id=?").run(canonical(next), documentId);
    });
    return { document: structuredClone(next), version: structuredClone(version) };
  }

  events(after = 0) {
    if (!Number.isSafeInteger(after) || after < 0) throw new Error("Invalid workbench event cursor");
    return (this.db.prepare("SELECT * FROM events WHERE sequence>? ORDER BY sequence").all(after) as any[]).map(row => ({ sequence: row.sequence, type: row.type, payload: JSON.parse(row.payload), previousHash: row.previous_hash, hash: row.hash } satisfies WorkbenchEvent));
  }

  verify() {
    let previous = "0".repeat(64), sequence = 0;
    for (const event of this.events()) {
      if (event.sequence !== ++sequence || event.previousHash !== previous || digest({ sequence: event.sequence, type: event.type, payload: event.payload, previousHash: event.previousHash }) !== event.hash) throw new Error(`Workbench event integrity error at ${sequence}`);
      previous = event.hash;
    }
    const meta = this.db.prepare("SELECT version,last_hash FROM workbench_meta WHERE id=1").get() as { version: number; last_hash: string };
    if (meta.version !== sequence || meta.last_hash !== previous) throw new Error("Workbench event head mismatch");
    return { version: sequence, events: sequence };
  }

  close() { this.db.close(); }

  /** Register a short-lived session credential for persistence-time redaction.
   * The value is kept only in this process and never enters the database. */
  registerSecret(value: string) {
    if (typeof value !== "string" || value.length < 1 || value.length > 4096) throw new Error("Invalid workbench secret");
    this.secretRefs.set(value, (this.secretRefs.get(value) ?? 0) + 1);
  }

  unregisterSecret(value: string) {
    const count = this.secretRefs.get(value); if (!count) return;
    if (count === 1) this.secretRefs.delete(value); else this.secretRefs.set(value, count - 1);
  }

  private requireSession(id: string) { const session = this.getSession(id); if (!session) throw new Error("Workbench session not found"); return session; }
  private bounded(value: unknown) {
    assertJson(value);
    const clean = this.sanitize(value);
    assertJson(clean);
    const size = Buffer.byteLength(JSON.stringify(clean), "utf8");
    if (size > this.limits.maxRecordBytes) throw new Error("Workbench record exceeds the configured size limit");
    return clean;
  }
  private parseRecord<K extends keyof typeof WorkbenchSchemas>(kind: K, value: unknown) {
    return parseWorkbenchRecord(kind, this.bounded(value));
  }
  private validateChatProviderProfile(value: unknown): ChatProviderProfile {
    const cleaned = this.bounded(value);
    if (!cleaned || typeof cleaned !== "object" || Array.isArray(cleaned)) throw new Error("Invalid persisted chat provider profile");
    const profile = cleaned as Record<string, unknown>;
    const validApi = ["openai-responses", "openai-completions", "anthropic-messages", "google-generative-ai", "mistral-conversations"].includes(String(profile.api));
    if (!profile || typeof profile !== "object" || Array.isArray(profile) || Object.keys(profile).some(key => !["id", "name", "api", "baseUrl", "models", "defaultModel", "requiresKey", "maxOutputTokens", "createdAt", "updatedAt"].includes(key)) ||
      typeof profile.id !== "string" || !ID.test(profile.id) || typeof profile.name !== "string" || !profile.name.trim() || profile.name.length > 100 || !validApi ||
      typeof profile.baseUrl !== "string" || profile.baseUrl.length > 2048 || !Array.isArray(profile.models) || profile.models.length > 2048 || profile.models.some(model => typeof model !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(model)) ||
      (profile.defaultModel !== null && (typeof profile.defaultModel !== "string" || !profile.models.includes(profile.defaultModel))) || typeof profile.requiresKey !== "boolean" ||
      !Number.isSafeInteger(profile.maxOutputTokens) || Number(profile.maxOutputTokens) < 16 || Number(profile.maxOutputTokens) > 8192 ||
      typeof profile.createdAt !== "string" || typeof profile.updatedAt !== "string") throw new Error("Invalid persisted chat provider profile");
    return profile as unknown as ChatProviderProfile;
  }
  private cleanJson(value: JsonValue) { return this.bounded(value) as JsonValue; }
  private ensureCapacity(query: string, limit: number, ...parameters: (string | number)[]) {
    const row = this.db.prepare(query).get(...parameters) as { count: number };
    if (row.count >= limit) throw new Error("Workbench capacity limit reached");
  }
  private assertStorageCapacity(reserveBytes: number) {
    const database = join(this.directory, "workbench.sqlite"), wal = `${database}-wal`;
    const bytes = (existsSync(database) ? statSync(database).size : 0) + (existsSync(wal) ? statSync(wal).size : 0);
    if (bytes + reserveBytes > this.limits.maxDatabaseBytes) throw new Error("Workbench database capacity reached");
  }
  private updateSession(session: WorkbenchSession, eventType: string) {
    const parsed = this.parseRecord("WorkbenchSession", session);
    this.write(eventType, { sessionId: parsed.id }, () => { this.db.prepare("UPDATE sessions SET data=? WHERE id=?").run(canonical(parsed), parsed.id); });
  }
  private write(type: string, payload: JsonValue, action: () => void) {
    if (this.inTransaction) throw new Error("Nested workbench transaction");
    const safePayload = this.cleanJson(payload);
    this.assertStorageCapacity(this.limits.maxRecordBytes + this.limits.maxEventBytes);
    this.db.exec("BEGIN IMMEDIATE"); this.inTransaction = true;
    try {
      const meta = this.db.prepare("SELECT version,last_hash FROM workbench_meta WHERE id=1").get() as { version: number; last_hash: string };
      if (meta.version >= this.limits.maxEvents) throw new Error("Workbench event capacity reached");
      const event = { sequence: meta.version + 1, type, payload: safePayload, previousHash: meta.last_hash };
      if (Buffer.byteLength(canonical(event), "utf8") > this.limits.maxEventBytes) throw new Error("Workbench event exceeds the configured size limit");
      const hash = digest(event);
      action(); this.assertStorageCapacity(0); this.db.prepare("INSERT INTO events VALUES(?,?,?,?,?)").run(event.sequence, event.type, canonical(event.payload), event.previousHash, hash);
      this.db.prepare("UPDATE workbench_meta SET version=?,last_hash=? WHERE id=1").run(event.sequence, hash);
      this.db.exec("COMMIT");
    } catch (error) { try { this.db.exec("ROLLBACK"); } finally { throw error; } }
    finally { this.inTransaction = false; }
  }
}
