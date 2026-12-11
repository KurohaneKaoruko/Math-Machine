import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { existsSync, mkdirSync, readdirSync, lstatSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  audit, configuredOptions, driverFactoryFor, inspect, inspectEvents, parseConfig, parseProblemInput,
  readConfiguration, readHistory, readReport, requestControl, startResearch, startResume, validateResourceGrant,
  type RunHandle, type RunSnapshot,
} from "../api/index.js";
import { redactor } from "../storage/redaction.js";
import { ChatSessionManager } from "./chat.js";
import { WorkbenchStore } from "../storage/workbench-store.js";
import { ResearchPlanManager } from "../research/orchestration.js";
import { ResearchAggregator } from "../research/aggregation.js";
import { ResearchDocumentManager } from "../research/documents.js";

const RUN_ID = /^run-[A-Za-z0-9-]{1,80}$/;
const DEFAULT_BODY_LIMIT = 1024 * 1024;
const DEFAULT_HISTORY_LIMIT = 128;
const CONFIG_KEYS = new Set([
  "schemaVersion", "runRoot", "provider", "seed", "budget", "concurrency", "maxBranches",
  "maxPlanningRounds", "stagnationLimit", "retry", "activeTimeLimitMs", "deadline", "unattended",
  "permissions", "redactEnvNames", "execution", "interpretations",
]);

export interface WebServerOptions {
  host?: string;
  port?: number;
  dataRoot?: string;
  workspaceRoot?: string;
  staticRoot?: string;
  maxBodyBytes?: number;
  maxHistoryLimit?: number;
  maxSseConnections?: number;
  chatSessions?: ChatSessionManager;
}

export interface WebServerAddress { host: string; port: number; dataRoot: string }

class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); this.name = "HttpError"; }
}

function object(value: unknown, name: string): Record<string, any> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new HttpError(400, "invalid_json", `${name} must be a JSON object`);
  return value as Record<string, any>;
}

function ownKeys(value: Record<string, any>, allowed: Iterable<string>, message = "Unknown request field") {
  const accepted = new Set(allowed);
  for (const key of Object.keys(value)) if (!accepted.has(key)) throw new HttpError(400, "unknown_field", `${message}: ${key}`);
}

function jsonHeaders() { return { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" }; }
function safeRunId(value: string | undefined): string { if (!value || !RUN_ID.test(value)) throw new HttpError(400, "invalid_run_id", "Invalid run id"); return value; }
function errorMessage(error: unknown) { const text = redactor()(error instanceof Error ? error.message : String(error)); return text.length > 512 ? `${text.slice(0, 512)}…` : text; }
function isConflict(error: unknown) { return /(?:locked|conflict|terminal|read-only|resumable|authorization version|active writer|already exists|cannot be reactivated|same inactive|版本已变化|version changed)/i.test(errorMessage(error)); }
function isPlainRecord(value: unknown): value is Record<string, any> { return !!value && typeof value === "object" && !Array.isArray(value); }
function sleep(ms: number) { return delay(ms).then(() => undefined); }

export class WebServer {
  readonly host: string;
  readonly port: number;
  readonly dataRoot: string;
  readonly workspaceRoot: string;
  readonly staticRoot: string;
  readonly maxBodyBytes: number;
  readonly maxHistoryLimit: number;
  readonly maxSseConnections: number;
  private readonly server: Server;
  private readonly active = new Map<string, RunHandle>();
  private readonly customChatSessions: boolean;
  private chatSessions: ChatSessionManager;
  private workbenchStore?: WorkbenchStore;
  private planManager?: ResearchPlanManager;
  private planAggregator?: ResearchAggregator;
  private documentManager?: ResearchDocumentManager;
  private sseConnections = 0;
  private listening = false;

  constructor(options: WebServerOptions = {}) {
    this.host = options.host ?? process.env.MATH_MACHINE_WEB_HOST ?? "127.0.0.1";
    this.port = options.port ?? Number(process.env.MATH_MACHINE_WEB_PORT ?? 8787);
    if (!Number.isInteger(this.port) || this.port < 0 || this.port > 65535) throw new Error("Invalid web port");
    this.dataRoot = resolve(options.dataRoot ?? process.env.MATH_MACHINE_DATA_ROOT ?? "runs/web");
    this.workspaceRoot = resolve(options.workspaceRoot ?? process.env.MATH_MACHINE_WORKSPACE_ROOT ?? process.cwd());
    this.staticRoot = resolve(options.staticRoot ?? join(dirname(fileURLToPath(import.meta.url)), "public"));
    this.maxBodyBytes = options.maxBodyBytes ?? Number(process.env.MATH_MACHINE_WEB_MAX_BODY_BYTES ?? DEFAULT_BODY_LIMIT);
    this.maxHistoryLimit = options.maxHistoryLimit ?? DEFAULT_HISTORY_LIMIT;
    this.maxSseConnections = options.maxSseConnections ?? Number(process.env.MATH_MACHINE_WEB_MAX_SSE ?? 32);
    if (!Number.isSafeInteger(this.maxBodyBytes) || this.maxBodyBytes < 1024 || this.maxBodyBytes > 16 * 1024 * 1024) throw new Error("Invalid web request body limit");
    if (!Number.isSafeInteger(this.maxHistoryLimit) || this.maxHistoryLimit < 1 || this.maxHistoryLimit > 128) throw new Error("Invalid web history limit");
    if (!Number.isSafeInteger(this.maxSseConnections) || this.maxSseConnections < 1 || this.maxSseConnections > 256) throw new Error("Invalid web SSE connection limit");
    this.ensureDataRoot();
    this.customChatSessions = options.chatSessions !== undefined;
    this.chatSessions = options.chatSessions ?? new ChatSessionManager({ workspaceRoot: this.workspaceRoot });
    this.server = createServer((request, response) => { void this.handle(request, response); });
    this.server.on("clientError", (_error, socket) => { socket.destroy(); });
  }

  private ensureDataRoot() {
    if (existsSync(this.dataRoot)) {
      const stat = lstatSync(this.dataRoot);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Web data root must be a real directory");
    } else mkdirSync(this.dataRoot, { recursive: true, mode: 0o700 });
  }

  async listen(): Promise<WebServerAddress> {
    if (this.listening) return this.address();
    await new Promise<void>((resolvePromise, reject) => {
      const onError = (error: Error) => { this.server.off("listening", onListening); reject(error); };
      const onListening = () => { this.server.off("error", onError); this.listening = true; resolvePromise(); };
      this.server.once("error", onError); this.server.once("listening", onListening); this.server.listen(this.port, this.host);
    });
    return this.address();
  }

  address(): WebServerAddress {
    const address = this.server.address();
    return { host: this.host, port: typeof address === "object" && address ? address.port : this.port, dataRoot: this.dataRoot };
  }

  async close() {
    if (!this.listening) return;
    for (const handle of this.active.values()) handle.pause();
    this.server.closeAllConnections();
    await new Promise<void>((resolvePromise, reject) => this.server.close(error => error ? reject(error) : resolvePromise()));
    this.listening = false;
    await Promise.allSettled([...this.active.values()].map(handle => handle.result));
    this.workbenchStore?.close();
  }

  private runDirectory(runId: string) {
    safeRunId(runId);
    const directory = join(this.dataRoot, runId);
    if (relative(this.dataRoot, directory).startsWith("..")) throw new HttpError(400, "invalid_run_id", "Invalid run id");
    if (existsSync(directory) && lstatSync(directory).isSymbolicLink()) throw new HttpError(400, "unsafe_run_path", "Run path is not a regular directory");
    return directory;
  }

  private findRun(runId: string) {
    const directory = this.runDirectory(runId);
    if (!existsSync(directory) || !lstatSync(directory).isDirectory()) throw new HttpError(404, "run_not_found", "Run not found");
    const database = join(directory, "run.sqlite");
    if (!existsSync(database) || lstatSync(database).isSymbolicLink() || !statSync(database).isFile()) throw new HttpError(404, "run_not_found", "Run not found");
    return directory;
  }

  private clean<T>(value: T): T { return redactor()(value) as T; }
  private send(response: ServerResponse, status: number, value: unknown, options: { preserveText?: boolean } = {}) { response.writeHead(status, jsonHeaders()); response.end(JSON.stringify(options.preserveText ? redactor([], process.env, { truncatePublicText: false })(value) : this.clean(value))); }
  private sendError(response: ServerResponse, error: unknown) {
    const status = error instanceof HttpError ? error.status : isConflict(error) ? 409 : 400;
    const code = error instanceof HttpError ? error.code : status === 409 ? "conflict" : "request_failed";
    const message = errorMessage(error), safeMessage = this.workbenchStore?.sanitize(message) ?? message;
    this.send(response, status, { error: { code, message: safeMessage } });
  }

  private async body(request: IncomingMessage): Promise<Record<string, any>> {
    const declared = Number(request.headers["content-length"] ?? 0);
    if (Number.isFinite(declared) && declared > this.maxBodyBytes) throw new HttpError(413, "body_too_large", "Request body exceeds the configured limit");
    const chunks: Buffer[] = []; let size = 0;
    for await (const chunk of request) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.length; if (size > this.maxBodyBytes) throw new HttpError(413, "body_too_large", "Request body exceeds the configured limit"); chunks.push(bytes);
    }
    if (!chunks.length) throw new HttpError(400, "invalid_json", "JSON request body is required");
    try { return object(JSON.parse(Buffer.concat(chunks).toString("utf8")), "request"); }
    catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(400, "invalid_json", "Request body is not valid JSON"); }
  }

  private config(value: unknown) {
    if (value !== undefined && !isPlainRecord(value)) throw new HttpError(400, "invalid_config", "config must be a JSON object");
    const supplied = value ? { ...(value as Record<string, any>) } : {};
    ownKeys(supplied, CONFIG_KEYS, "Unknown configuration field");
    const config = { ...supplied, schemaVersion: 1, runRoot: this.dataRoot, provider: supplied.provider ?? { mode: "mock" }, execution: { mode: "continuous", ...(supplied.execution ?? {}) } };
    try {
      const parsed = parseConfig(config);
      if (parsed.execution?.mode !== "continuous") throw new Error("Web runs require execution.mode=continuous");
      return parsed;
    } catch (error) { throw new HttpError(400, "invalid_config", errorMessage(error)); }
  }

  private activeFor(runId: string) { return this.active.get(runId); }
  private snapshot(runId: string): RunSnapshot {
    try { return inspect(this.findRun(runId)); }
    catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(422, "unreadable_run", "Run data cannot be read"); }
  }
  private async waitForInitial(handle: RunHandle, runId: string) {
    for (let attempt = 0; attempt < 200; attempt++) { const snapshot = handle.snapshot(); if (snapshot) return snapshot; await sleep(5); }
    try { return this.snapshot(runId); } catch { return null; }
  }

  private async createRun(request: IncomingMessage, response: ServerResponse) {
    const input = await this.body(request); ownKeys(input, ["problem", "config", "runId"]);
    if (input.runId !== undefined) safeRunId(input.runId);
    let problem: ReturnType<typeof parseProblemInput>, config;
    try { problem = parseProblemInput(input.problem); config = this.config(input.config); }
    catch (error) { throw new HttpError(400, "invalid_input", errorMessage(error)); }
    const runId = input.runId ?? `run-${randomUUID()}`, directory = this.runDirectory(runId);
    if (existsSync(directory)) throw new HttpError(409, "run_exists", "Run id already exists");
    const { onEvent: _onEvent, ...options } = configuredOptions(config, directory, problem), handle = startResearch({ ...options, runId });
    this.active.set(runId, handle);
    handle.result.then(() => { if (this.active.get(runId) === handle) this.active.delete(runId); }, () => { if (this.active.get(runId) === handle) this.active.delete(runId); });
    const snapshot = await this.waitForInitial(handle, runId);
    this.send(response, 202, { runId, directory: runId, active: true, snapshot });
  }

  private async resumeRun(request: IncomingMessage, response: ServerResponse, runId: string, grantOnly = false) {
    const input = await this.body(request); ownKeys(input, grantOnly ? ["resourceGrant"] : ["answers", "resourceGrant"]);
    const directory = this.findRun(runId);
    if (this.activeFor(runId)) throw new HttpError(409, "run_active", "Run already has an active writer");
    let savedConfig;
    try { savedConfig = parseConfig(readConfiguration(directory)); }
    catch { throw new HttpError(422, "unreadable_configuration", "Persisted run configuration cannot be read"); }
    if (input.resourceGrant !== undefined) {
      try { validateResourceGrant(directory, input.resourceGrant); }
      catch (error) { throw new HttpError(isConflict(error) ? 409 : 400, isConflict(error) ? "grant_conflict" : "invalid_grant", errorMessage(error)); }
    }
    const handle = startResume({ directory, driverFactory: driverFactoryFor(savedConfig), ...(input.answers !== undefined ? { answers: input.answers } : {}), ...(input.resourceGrant !== undefined ? { resourceGrant: input.resourceGrant } : {}) });
    this.active.set(runId, handle);
    handle.result.then(() => { if (this.active.get(runId) === handle) this.active.delete(runId); }, () => { if (this.active.get(runId) === handle) this.active.delete(runId); });
    const snapshot = await this.waitForInitial(handle, runId);
    this.send(response, 202, { runId, directory: runId, active: true, grantSubmitted: input.resourceGrant !== undefined, snapshot });
  }

  private async controlRun(request: IncomingMessage, response: ServerResponse, runId: string) {
    const input = await this.body(request); ownKeys(input, ["action", "expectedVersion"]);
    if (input.action !== "pause" && input.action !== "cancel") throw new HttpError(400, "invalid_action", "action must be pause or cancel");
    if (input.expectedVersion !== undefined && (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0)) throw new HttpError(400, "invalid_version", "expectedVersion must be a non-negative integer");
    const directory = this.findRun(runId), current = this.snapshot(runId);
    if (input.expectedVersion !== undefined && current.stateVersion !== input.expectedVersion) throw new HttpError(409, "state_version_conflict", "Run state version changed");
    const result = await requestControl(directory, input.action);
    this.send(response, "terminal" in result && result.terminal ? 409 : 202, { directory: runId, ...result, snapshot: this.snapshot(runId) });
  }

  private history(runId: string, url: URL) {
    const directory = this.findRun(runId), limitValue = url.searchParams.get("limit"), limit = limitValue === null ? 50 : Number(limitValue);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > this.maxHistoryLimit) throw new HttpError(400, "invalid_limit", `limit must be between 1 and ${this.maxHistoryLimit}`);
    const query: Record<string, any> = { limit };
    for (const key of ["kind", "problemId", "branchId", "routeId", "epochId", "cursor"] as const) { const value = url.searchParams.get(key); if (value !== null) query[key] = value; }
    const snapshot = this.snapshot(runId);
    if (snapshot.schemaVersion === 1) {
      if (Object.keys(query).some(key => !["limit", "cursor"].includes(key))) throw new HttpError(400, "unsupported_history_filter", "Schema 1 history only supports cursor and limit");
      const after = query.cursor ? Number(query.cursor) : 0; if (!Number.isSafeInteger(after) || after < 0) throw new HttpError(400, "invalid_cursor", "Invalid history cursor");
      const all = inspectEvents(directory) as any[], records = all.filter(event => Number(event.stateVersion ?? event.sequence) > after).slice(0, limit), last = Number(records.at(-1)?.stateVersion ?? records.at(-1)?.sequence ?? after);
      return { schemaVersion: 1, runId, stateVersion: snapshot.stateVersion, records, nextCursor: records.length === limit && all.some(event => Number(event.stateVersion ?? event.sequence) > last) ? String(last) : null };
    }
    try { return readHistory(directory, query); } catch (error) { throw new HttpError(400, "invalid_history_query", errorMessage(error)); }
  }

  private staticPath(pathname: string) {
    const requested = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    if (!requested || requested.includes("\\") || requested.split("/").some(part => !part || part === "." || part === "..")) throw new HttpError(404, "not_found", "Not found");
    const candidate = resolve(this.staticRoot, requested);
    if (relative(this.staticRoot, candidate).startsWith("..")) throw new HttpError(404, "not_found", "Not found");
    if (!existsSync(candidate) || !lstatSync(candidate).isFile()) throw new HttpError(404, "not_found", "Not found");
    return candidate;
  }

  private serveStatic(response: ServerResponse, pathname: string) {
    const file = this.staticPath(pathname), type = ({ ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf" } as Record<string, string>)[extname(file)] ?? "application/octet-stream";
    response.writeHead(200, { "content-type": type, "cache-control": "no-cache", "x-content-type-options": "nosniff" }); response.end(readFileSync(file));
  }

  private async events(request: IncomingMessage, response: ServerResponse, runId: string, url: URL) {
    if (this.sseConnections >= this.maxSseConnections) throw new HttpError(429, "sse_limit", "Too many event connections");
    const directory = this.findRun(runId), snapshot = this.snapshot(runId), rawAfter = url.searchParams.get("after") ?? url.searchParams.get("cursor") ?? request.headers["last-event-id"] ?? "0", after = Number(rawAfter);
    if (!Number.isSafeInteger(after) || after < 0 || after > snapshot.stateVersion) throw new HttpError(400, "invalid_cursor", "Invalid event cursor");
    this.sseConnections++; response.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" });
    let last = after;
    const write = (name: string, value: unknown, version?: number) => { if (version !== undefined && version <= last) return; if (version !== undefined) last = version; response.write(`${version === undefined ? "" : `id: ${version}\n`}event: ${name}\ndata: ${JSON.stringify(this.clean(value))}\n\n`); };
    const committed = (event: any) => { const version = Number(event.stateVersion ?? event.sequence), committedEvent = typeof event.hash === "string" || typeof event.commitHash === "string"; if (committedEvent && Number.isSafeInteger(version)) write("commit", event, version); };
    const handle = this.activeFor(runId), unsubscribe = handle?.subscribe(committed);
    try {
      for (const event of inspectEvents(directory, { after }) as any[]) committed(event);
      write("snapshot", { runId, stateVersion: last, snapshot: this.snapshot(runId) });
      const heartbeat = setInterval(() => { if (!response.destroyed) response.write(": keep-alive\n\n"); }, 15000); heartbeat.unref();
      await new Promise<void>(resolvePromise => { request.once("close", resolvePromise); response.once("close", resolvePromise); }); clearInterval(heartbeat);
    } finally { unsubscribe?.(); this.sseConnections--; if (!response.writableEnded) response.end(); }
  }

  private chatSse(response: ServerResponse) {
    if (this.sseConnections >= this.maxSseConnections) throw new HttpError(429, "sse_limit", "Too many event connections");
    this.sseConnections++;
    response.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" });
    let released = false;
    const release = () => { if (!released) { released = true; this.sseConnections--; } };
    response.once("close", release);
    return release;
  }

  private chatEvent(response: ServerResponse, name: string, value: unknown) {
    if (response.destroyed || response.writableEnded) return;
    response.write(`event: ${name}\ndata: ${JSON.stringify(this.clean(value))}\n\n`);
  }

  private ensureChatSessions() {
    if (!this.workbenchStore) {
      this.workbenchStore = new WorkbenchStore(join(this.dataRoot, "workbench"));
      if (!this.customChatSessions) this.chatSessions = new ChatSessionManager({ store: this.workbenchStore, workspaceRoot: this.workspaceRoot });
    }
    return this.chatSessions;
  }

  private ensurePlanManager() {
    this.ensureChatSessions();
    if (!this.workbenchStore) throw new Error("Workbench store is unavailable");
    this.planManager ??= new ResearchPlanManager(this.workbenchStore);
    return this.planManager;
  }

  private ensureDocumentManager() {
    this.ensureChatSessions();
    if (!this.workbenchStore) throw new Error("Workbench store is unavailable");
    this.documentManager ??= new ResearchDocumentManager(this.workbenchStore);
    return this.documentManager;
  }

  private async handle(request: IncomingMessage, response: ServerResponse) {
    try {
      const url = new URL(request.url ?? "/", "http://localhost"), pathname = decodeURIComponent(url.pathname);
      if (request.method === "GET" && pathname === "/healthz") return this.send(response, 200, { status: "ok", service: "math-machine-web" });
      if (request.method === "GET" && !pathname.startsWith("/api/")) return this.serveStatic(response, pathname);
      if (request.method === "POST" && pathname === "/api/workspaces") {
        const input = await this.body(request); ownKeys(input, ["id", "title", "goal", "budget"]);
        this.ensureChatSessions();
        return this.send(response, 201, this.workbenchStore!.createWorkspace(input as any));
      }
      const workspaceDocumentsMatch = pathname.match(/^\/api\/workspaces\/([A-Za-z0-9][A-Za-z0-9_.:-]{0,127})\/documents$/);
      if (workspaceDocumentsMatch) {
        const workspaceId = workspaceDocumentsMatch[1]!, manager = this.ensureDocumentManager();
        if (request.method === "GET") return this.send(response, 200, { documents: manager.list(workspaceId) });
        if (request.method === "POST") {
          const input = await this.body(request); ownKeys(input, ["sessionId", "title", "body", "sections", "author", "evidenceIds", "citationIds"]);
          return this.send(response, 201, manager.create({ ...input, workspaceId } as any));
        }
      }
      const documentMatch = pathname.match(/^\/api\/documents\/(document-[A-Za-z0-9-]{1,80})(?:\/(versions|append|export))?$/);
      if (documentMatch) {
        const documentId = documentMatch[1]!, action = documentMatch[2], manager = this.ensureDocumentManager();
        if (!action && request.method === "GET") {
          const requestedVersion = url.searchParams.get("version"), version = requestedVersion === null ? undefined : Number(requestedVersion);
          if (version !== undefined && (!Number.isSafeInteger(version) || version < 1)) throw new HttpError(400, "invalid_version", "version must be a positive integer");
          return this.send(response, 200, manager.get(documentId, version));
        }
        if (action === "versions" && request.method === "GET") return this.send(response, 200, { versions: manager.versions(documentId) });
        if (action === "append" && request.method === "POST") {
          const input = await this.body(request); ownKeys(input, ["expectedVersion", "body", "author", "evidenceIds", "citationIds"]);
          return this.send(response, 200, manager.append(documentId, input as any));
        }
        if (!action && request.method === "PATCH") {
          const input = await this.body(request); ownKeys(input, ["expectedVersion", "body", "sections", "title", "author", "evidenceIds", "citationIds", "verificationState"]);
          return this.send(response, 200, manager.revise(documentId, input as any));
        }
        if (action === "export" && request.method === "GET") {
          const format = url.searchParams.get("format") ?? "json", requestedVersion = url.searchParams.get("version");
          if (format !== "json" && format !== "markdown") throw new HttpError(400, "invalid_format", "format must be json or markdown");
          const version = requestedVersion === null ? undefined : Number(requestedVersion);
          if (version !== undefined && (!Number.isSafeInteger(version) || version < 1)) throw new HttpError(400, "invalid_version", "version must be a positive integer");
          const content = manager.export(documentId, version, format);
          response.writeHead(200, { "content-type": format === "json" ? "application/json; charset=utf-8" : "text/markdown; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "content-disposition": `attachment; filename="${documentId}.${format === "json" ? "json" : "md"}"` });
          response.end(content); return;
        }
      }
      const workspacePlanMatch = pathname.match(/^\/api\/workspaces\/([A-Za-z0-9][A-Za-z0-9_.:-]{0,127})\/plans$/);
      if (workspacePlanMatch) {
        const workspaceId = workspacePlanMatch[1]!;
        if (request.method === "GET") return this.send(response, 200, { plans: this.ensurePlanManager().list(workspaceId) });
        if (request.method === "POST") {
          const input = await this.body(request); ownKeys(input, ["id", "runId", "goal", "subproblems", "successCriteria", "unknowns", "budget"]);
          return this.send(response, 201, this.ensurePlanManager().create(workspaceId, input as any));
        }
      }
      const planMatch = pathname.match(/^\/api\/plans\/(plan-[A-Za-z0-9-]{1,80})(?:\/(approve|cancel|summary|link-run|run|run-control|run-resource-grant|run-audit))?$/);
      if (planMatch) {
        const planId = planMatch[1]!, action = planMatch[2], manager = this.ensurePlanManager();
        if (!action && request.method === "GET") return this.send(response, 200, manager.status(planId));
        if (action === "summary" && request.method === "GET") { this.planAggregator ??= new ResearchAggregator(this.workbenchStore!, manager); return this.send(response, 200, this.planAggregator.summarize(planId)); }
        if (action === "run" && request.method === "GET") return this.send(response, 200, manager.linkedRun(planId, this.findRun(manager.status(planId).runId!)));
        if (action === "run-audit" && request.method === "GET") return this.send(response, 200, await manager.auditLinkedRun(planId, this.findRun(manager.status(planId).runId!)));
        if (action === "link-run" && request.method === "POST") { const input = await this.body(request); ownKeys(input, ["runId"]); return this.send(response, 200, manager.linkRun(planId, input.runId, this.findRun(input.runId))); }
        if (action === "run-control" && request.method === "POST") { const input = await this.body(request); ownKeys(input, ["action"]); if (input.action !== "pause" && input.action !== "cancel") throw new HttpError(400, "invalid_action", "action must be pause or cancel"); const plan = manager.status(planId); return this.send(response, 202, manager.controlLinkedRun(planId, this.findRun(plan.runId!), input.action)); }
        if (action === "run-resource-grant" && request.method === "POST") { const input = await this.body(request); ownKeys(input, ["resourceGrant"]); const plan = manager.status(planId); return this.send(response, 200, manager.validateLinkedGrant(planId, this.findRun(plan.runId!), input.resourceGrant)); }
        if (!action && request.method === "PATCH") {
          const input = await this.body(request); ownKeys(input, ["expectedVersion", "goal", "subproblems", "successCriteria", "unknowns", "budget"]);
          const { expectedVersion, ...patch } = input; return this.send(response, 200, manager.edit(planId, expectedVersion, patch));
        }
        if (action === "approve" && request.method === "POST") { const input = await this.body(request); ownKeys(input, ["expectedVersion"]); return this.send(response, 200, manager.approve(planId, input.expectedVersion)); }
        if (action === "cancel" && request.method === "POST") { const input = await this.body(request); ownKeys(input, ["reason"]); return this.send(response, 200, manager.cancel(planId, input.reason)); }
      }
      if (request.method === "GET" && pathname === "/api/chat/providers") return this.send(response, 200, { providers: this.ensureChatSessions().listProviders() });
      if (request.method === "POST" && pathname === "/api/chat/providers") {
        const input = await this.body(request); ownKeys(input, ["name", "api", "baseUrl", "apiKey", "requiresKey", "models", "maxOutputTokens"]);
        try { return this.send(response, 201, this.ensureChatSessions().addProvider(input)); }
        catch (error) { throw new HttpError(400, "invalid_model_provider", errorMessage(error)); }
      }
      const providerMatch = pathname.match(/^\/api\/chat\/providers\/([0-9a-f-]{36})(?:\/(discover))?$/i);
      if (providerMatch) {
        const manager = this.ensureChatSessions(), providerId = providerMatch[1]!, action = providerMatch[2];
        if (action === "discover" && request.method === "POST") {
          const input = await this.body(request); ownKeys(input, ["preview"]);
          if (input.preview !== undefined && typeof input.preview !== "boolean") throw new HttpError(400, "invalid_model_provider", "preview 必须是布尔值");
          return this.send(response, 200, input.preview === true ? await manager.previewProviderModels(providerId) : await manager.discoverProviderModels(providerId));
        }
        if (!action && request.method === "PATCH") {
          const input = await this.body(request); ownKeys(input, ["name", "api", "baseUrl", "apiKey", "clearApiKey", "requiresKey", "models", "defaultModel", "maxOutputTokens"]);
          try { return this.send(response, 200, manager.updateProvider(providerId, input)); }
          catch (error) { throw new HttpError(400, "invalid_model_provider", errorMessage(error)); }
        }
        if (!action && request.method === "DELETE") return this.send(response, 200, manager.removeProvider(providerId));
      }
      if (request.method === "GET" && pathname === "/api/chat/sessions") return this.send(response, 200, { sessions: this.ensureChatSessions().list() });
      if (request.method === "GET" && pathname === "/api/chat/workspace-directories") {
        return this.send(response, 200, this.ensureChatSessions().browseWorkingDirectory(url.searchParams.get("path") ?? "."));
      }
      if (request.method === "POST" && pathname === "/api/chat/sessions") {
        const input = await this.body(request); ownKeys(input, ["baseUrl", "model", "apiKey", "maxOutputTokens", "protocol", "providerId"]);
        try { return this.send(response, 201, typeof input.providerId === "string" ? this.ensureChatSessions().createFromProvider(input.providerId, input.model) : this.ensureChatSessions().create(input)); }
        catch (error) { throw new HttpError(400, "invalid_chat_config", errorMessage(error)); }
      }
      const chatPlansMatch = pathname.match(/^\/api\/chat\/sessions\/([0-9a-f-]{36})\/plans(?:\/(plan-[A-Za-z0-9-]{1,80})(?:\/(approve|cancel|edit|summary|document))?)?$/i);
      if (chatPlansMatch) {
        const chatSessions = this.ensureChatSessions(), sessionId = chatPlansMatch[1]!, planId = chatPlansMatch[2], planAction = chatPlansMatch[3];
        if (!planId && request.method === "GET") return this.send(response, 200, { plans: chatSessions.listPlans(sessionId) });
        if (planId && planAction === "summary" && request.method === "GET") return this.send(response, 200, chatSessions.planSummary(sessionId, planId));
        if (planId && planAction === "document" && request.method === "POST") { const input = await this.body(request); ownKeys(input, []); return this.send(response, 201, chatSessions.savePlanDocument(sessionId, planId), { preserveText: true }); }
        if (planId && planAction === "approve" && request.method === "POST") {
          const input = await this.body(request); ownKeys(input, ["expectedVersion"]);
          if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) throw new HttpError(400, "invalid_version", "expectedVersion must be a positive integer");
          return this.send(response, 200, chatSessions.approvePlan(sessionId, planId, input.expectedVersion));
        }
        if (planId && planAction === "cancel" && request.method === "POST") {
          const input = await this.body(request); ownKeys(input, ["reason"]);
          if (input.reason !== undefined && (typeof input.reason !== "string" || input.reason.length > 4096)) throw new HttpError(400, "invalid_reason", "reason must be a string no longer than 4096 characters");
          return this.send(response, 200, chatSessions.cancelPlan(sessionId, planId, input.reason));
        }
        if (planId && planAction === "edit" && request.method === "PATCH") {
          const input = await this.body(request); ownKeys(input, ["expectedVersion", "goal", "subproblems", "successCriteria", "unknowns", "budget"]);
          if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) throw new HttpError(400, "invalid_version", "expectedVersion must be a positive integer");
          const { expectedVersion, ...patch } = input;
          return this.send(response, 200, chatSessions.editPlan(sessionId, planId, expectedVersion, patch));
        }
      }
      const chatResourceMatch = pathname.match(/^\/api\/chat\/sessions\/([0-9a-f-]{36})\/(tasks|evidence|documents)\/([A-Za-z0-9][A-Za-z0-9_.:-]{0,127})(?:\/(versions))?$/i);
      if (chatResourceMatch) {
        const manager = this.ensureChatSessions(), [, sessionId, kind, id, action] = chatResourceMatch;
        if (request.method === "GET" && !action && kind === "tasks") return this.send(response, 200, manager.taskDetail(sessionId!, id!));
        if (request.method === "GET" && !action && kind === "evidence") return this.send(response, 200, manager.evidenceDetail(sessionId!, id!));
        if (kind === "documents") {
          if (request.method === "GET" && action === "versions") return this.send(response, 200, manager.documentVersions(sessionId!, id!));
          if (request.method === "GET" && !action) return this.send(response, 200, manager.documentDetail(sessionId!, id!, url.searchParams.has("version") ? Number(url.searchParams.get("version")) : undefined), { preserveText: true });
          if (request.method === "PATCH" && !action) { const input = await this.body(request); ownKeys(input, ["expectedVersion", "title", "body"]); return this.send(response, 200, manager.reviseDocument(sessionId!, id!, input as any), { preserveText: true }); }
        }
        throw new HttpError(404, "not_found", "Not found");
      }
      const chatMatch = pathname.match(/^\/api\/chat\/sessions\/([0-9a-f-]{36})(?:\/(messages|stop|restore|documents|model|workspace|workspace-directory))?$/i);
      if (chatMatch) {
        const chatSessions = this.ensureChatSessions();
        const sessionId = chatMatch[1]!, action = chatMatch[2];
        if (!action && request.method === "GET") return this.send(response, 200, chatSessions.inspect(sessionId));
        if (action === "workspace" && request.method === "GET") return this.send(response, 200, chatSessions.workspaceStatus(sessionId));
        if (action === "workspace-directory" && request.method === "GET") return this.send(response, 200, chatSessions.workingDirectory(sessionId));
        if (action === "workspace-directory" && request.method === "PATCH") {
          const input = await this.body(request); ownKeys(input, ["path", "allowWorkspaceWrites"]);
          try { return this.send(response, 200, chatSessions.setWorkingDirectory(sessionId, input.path, input.allowWorkspaceWrites)); }
          catch (error) { throw new HttpError(400, "invalid_working_directory", errorMessage(error)); }
        }
        if (!action && request.method === "DELETE") { chatSessions.delete(sessionId); return this.send(response, 200, { deleted: true }); }
        if (action === "documents" && request.method === "GET") {
          return this.send(response, 200, { documents: chatSessions.listDocuments(sessionId) });
        }
        if (action === "documents" && request.method === "POST") {
          const input = await this.body(request); ownKeys(input, ["title"]);
          return this.send(response, 201, chatSessions.saveConversationDocument(sessionId, input.title), { preserveText: true });
        }
        if (action === "stop" && request.method === "POST") { await this.body(request); return this.send(response, 200, chatSessions.stop(sessionId)); }
        if (action === "model" && request.method === "POST") {
          const input = await this.body(request); ownKeys(input, ["providerId", "model"]);
          try { return this.send(response, 200, chatSessions.switchModel(sessionId, input.providerId, input.model)); }
          catch (error) { throw new HttpError(400, "model_switch_failed", errorMessage(error)); }
        }
        if (action === "restore" && request.method === "POST") {
          const input = await this.body(request); ownKeys(input, ["baseUrl", "model", "apiKey", "maxOutputTokens", "protocol", "providerId"]);
          try { return this.send(response, 200, chatSessions.restore(sessionId, input)); }
          catch (error) { throw new HttpError(400, "invalid_chat_restore", errorMessage(error)); }
        }
        if (action === "messages" && request.method === "POST") {
          const input = await this.body(request); ownKeys(input, ["text"]);
          const controller = new AbortController();
          response.once("close", () => { if (!response.writableEnded) controller.abort(); });
           const release = this.chatSse(response);
           try {
             const result = await chatSessions.prompt(sessionId, input.text, controller.signal, event => this.chatEvent(response, event.type, event));
             this.chatEvent(response, "done", result); response.end(); return;
           } catch (error) {
              this.chatEvent(response, "error", { message: chatSessions.safeErrorMessage(sessionId, error) }); response.end(); return;
           } finally { release(); }
        }
      }
      if (request.method === "POST" && pathname === "/api/runs") return await this.createRun(request, response);
      if (request.method === "GET" && pathname === "/api/runs") {
        const limit = Number(url.searchParams.get("limit") ?? 128); if (!Number.isSafeInteger(limit) || limit < 1 || limit > 128) throw new HttpError(400, "invalid_limit", "limit must be between 1 and 128");
        const runs = readdirSync(this.dataRoot, { withFileTypes: true }).filter(entry => entry.isDirectory() && !entry.isSymbolicLink() && RUN_ID.test(entry.name)).slice(0, limit).flatMap(entry => { try { const snapshot = inspect(this.runDirectory(entry.name)); return [{ runId: entry.name, directory: entry.name, active: this.active.has(entry.name), snapshot: this.clean(snapshot) }]; } catch { return []; } });
        return this.send(response, 200, { runs });
      }
      const match = pathname.match(/^\/api\/runs\/([^/]+)(?:\/(events|history|report|audit|control|resume|resource-grant))?$/);
      if (!match) throw new HttpError(404, "not_found", "Not found");
      const runId = safeRunId(match[1]), action = match[2];
      if (!action && request.method === "GET") { const directory = this.findRun(runId); return this.send(response, 200, { runId, directory: runId, active: this.active.has(runId), configuration: this.clean(readConfiguration(directory)), snapshot: this.clean(inspect(directory)) }); }
      if (action === "events" && request.method === "GET") return await this.events(request, response, runId, url);
      if (action === "history" && request.method === "GET") return this.send(response, 200, this.history(runId, url));
       if (action === "report" && request.method === "GET") {
         let snapshot = this.snapshot(runId) as any;
         const handle = this.active.get(runId);
         if (handle && !["running", "created", "pausing", "cancelling"].includes(snapshot.lifecycle)) {
           await handle.result.catch(() => undefined);
           snapshot = this.snapshot(runId) as any;
         }
         return this.send(response, 200, { runId, directory: runId, report: this.clean(readReport(this.findRun(runId))), exportStatus: this.clean(snapshot.exportStatus ?? null) });
       }
      if (action === "audit" && request.method === "GET") return this.send(response, 200, await audit(this.findRun(runId), { exports: true }));
      if (action === "control" && request.method === "POST") return await this.controlRun(request, response, runId);
      if (action === "resume" && request.method === "POST") return await this.resumeRun(request, response, runId);
      if (action === "resource-grant" && request.method === "POST") return await this.resumeRun(request, response, runId, true);
      throw new HttpError(404, "not_found", "Not found");
    } catch (error) { if (!response.headersSent) this.sendError(response, error); else if (!response.writableEnded) response.end(); }
  }
}

export function createWebServer(options: WebServerOptions = {}) { return new WebServer(options); }
export async function startWebServer(options: WebServerOptions = {}) { const server = createWebServer(options); await server.listen(); return server; }
