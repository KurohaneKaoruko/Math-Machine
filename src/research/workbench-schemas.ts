import { arr, bool, compile, int, lit, map, nullable, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { JsonSchema } from "../domain/schemas.js";

const identifier = () => str({ minLength: 1, maxLength: 128, pattern: "^[A-Za-z0-9][A-Za-z0-9_.:-]*$" });
const shortText = () => str({ minLength: 1, maxLength: 4096 });
const longText = () => str({ minLength: 1, maxLength: 100_000 });
const digest = () => str({ pattern: "^[a-f0-9]{64}$" });
const positiveVersion = () => int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const timestamp = () => str({ minLength: 1, maxLength: 64 });

export const VerificationStateSchema = oneOf(["unverified", "candidate", "computed", "formal", "stale", "failed", "unavailable"]);
export type VerificationState = Static<typeof VerificationStateSchema>;

export const ToolStatusSchema = oneOf(["idle", "running", "succeeded", "failed", "cancelled", "unavailable"]);
export type ToolStatus = Static<typeof ToolStatusSchema>;

export const ToolCapabilitySchema = obj({
  schemaVersion: lit(1), id: identifier(), version: shortText(), description: shortText(), domains: arr(shortText(), { maxItems: 32 }),
  permissions: obj({ network: bool(), files: arr(shortText(), { maxItems: 32 }), externalProcess: bool() }),
  limits: obj({ maxInputBytes: int({ minimum: 1, maximum: 16 * 1024 * 1024 }), maxOutputBytes: int({ minimum: 1, maximum: 16 * 1024 * 1024 }), timeoutMs: int({ minimum: 1, maximum: 10 * 60 * 1000 }) }),
  replay: oneOf(["safe", "never"]), verificationMethod: oneOf(["none", "empirical", "exact-check", "formal"]),
});
export type ToolCapability = Static<typeof ToolCapabilitySchema>;

export const WorkbenchSessionSchema = obj({
  schemaVersion: lit(1), id: identifier(), workspaceId: identifier(), createdAt: timestamp(), updatedAt: timestamp(),
  model: shortText(), provider: shortText(), messageCount: int({ minimum: 0, maximum: 100_000 }),
  active: bool(), verificationState: VerificationStateSchema, citationIds: arr(identifier(), { maxItems: 1024, uniqueItems: true }),
  workingDirectory: opt(str({ maxLength: 1024 })), allowWorkspaceWrites: opt(bool()),
});
export type WorkbenchSession = Static<typeof WorkbenchSessionSchema>;

export const ResearchWorkspaceSchema = obj({
  schemaVersion: lit(1), id: identifier(), title: shortText(), goal: longText(), createdAt: timestamp(), updatedAt: timestamp(),
  status: oneOf(["draft", "planned", "running", "paused", "completed", "cancelled", "budget_exhausted"]),
  planVersion: positiveVersion(), planIds: opt(arr(identifier(), { maxItems: 128, uniqueItems: true })), taskIds: arr(identifier(), { maxItems: 256, uniqueItems: true }), evidenceIds: arr(identifier(), { maxItems: 4096, uniqueItems: true }),
  documentIds: arr(identifier(), { maxItems: 1024, uniqueItems: true }), citationIds: arr(identifier(), { maxItems: 4096, uniqueItems: true }),
  budget: obj({ maxTasks: int({ minimum: 1, maximum: 256 }), maxConcurrent: int({ minimum: 1, maximum: 64 }), maxTurnsPerTask: int({ minimum: 1, maximum: 128 }), maxTimeMs: int({ minimum: 1, maximum: 24 * 60 * 60 * 1000 }) }),
  stopReason: opt(nullable(shortText())),
});
export type ResearchWorkspace = Static<typeof ResearchWorkspaceSchema>;

export const ResearchTaskSchema = obj({
  schemaVersion: lit(1), id: identifier(), workspaceId: identifier(), planId: opt(identifier()), parentTaskId: opt(nullable(identifier())), goal: longText(), role: oneOf(["planner", "explorer", "skeptic", "verifier", "writer"]),
  subproblemId: opt(identifier()), planVersion: opt(positiveVersion()),
  dependsOn: arr(identifier(), { maxItems: 64, uniqueItems: true }), allowedTools: arr(identifier(), { maxItems: 64, uniqueItems: true }),
  status: oneOf(["pending", "running", "succeeded", "failed", "cancelled", "blocked", "unavailable"]), depth: int({ minimum: 0, maximum: 16 }),
  createdAt: timestamp(), updatedAt: timestamp(), activeTimeMs: opt(int({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })), output: opt(nullable(JsonSchema)), evidenceIds: arr(identifier(), { maxItems: 1024, uniqueItems: true }),
  usage: opt(obj({ requests: int({ minimum: 0 }), toolCalls: int({ minimum: 0 }), stopReason: nullable(shortText()) })),
});
export type ResearchTask = Static<typeof ResearchTaskSchema>;

export const ResearchPlanSchema = obj({
  schemaVersion: lit(1), id: identifier(), workspaceId: identifier(), runId: opt(identifier()), version: positiveVersion(), goal: longText(),
  revision: opt(positiveVersion()),
  subproblems: arr(obj({
    id: identifier(), goal: longText(), dependsOn: arr(identifier(), { maxItems: 64, uniqueItems: true }),
    successCriteria: arr(shortText(), { minItems: 1, maxItems: 32 }), unknowns: arr(shortText(), { maxItems: 32 }),
    allowedTools: arr(identifier(), { maxItems: 64, uniqueItems: true }), depth: int({ minimum: 0, maximum: 16 }),
  }), { minItems: 1, maxItems: 128 }),
  successCriteria: arr(shortText(), { minItems: 1, maxItems: 64 }), unknowns: arr(shortText(), { maxItems: 64 }),
  budget: obj({ maxTasks: int({ minimum: 1, maximum: 256 }), maxConcurrent: int({ minimum: 1, maximum: 64 }), maxTurnsPerTask: int({ minimum: 1, maximum: 128 }), maxTimeMs: int({ minimum: 1, maximum: 24 * 60 * 60 * 1000 }) }),
  status: oneOf(["draft", "approved", "running", "paused", "completed", "cancelled", "budget_exhausted"]), createdAt: timestamp(), updatedAt: timestamp(),
  cancelReason: opt(nullable(shortText())),
});
export type ResearchPlan = Static<typeof ResearchPlanSchema>;

export const ResearchEvidenceSchema = obj({
  schemaVersion: lit(1), id: identifier(), workspaceId: identifier(), sourceTaskId: identifier(), kind: oneOf(["calculation", "literature", "formal", "agent", "document"]),
  toolId: identifier(), toolVersion: shortText(), inputDigest: digest(), result: JsonSchema, verificationState: VerificationStateSchema,
  createdAt: timestamp(), artifactDigest: opt(nullable(digest())), citationIds: arr(identifier(), { maxItems: 1024, uniqueItems: true }),
});
export type ResearchEvidence = Static<typeof ResearchEvidenceSchema>;

export const ResearchCitationSchema = obj({
  schemaVersion: lit(1), id: identifier(), stableId: shortText(), title: shortText(), authors: arr(shortText(), { maxItems: 128 }),
  year: opt(int({ minimum: 0, maximum: 9999 })), provider: shortText(), url: opt(nullable(str({ maxLength: 4096 }))), accessedAt: timestamp(),
  abstract: opt(nullable(str({ maxLength: 50_000 }))), contentDigest: opt(nullable(digest())), contentPreview: opt(nullable(str({ maxLength: 16_384 }))), contentUntrusted: opt(bool()), contentStatus: oneOf(["metadata", "fetched", "unavailable"]),
});
export type ResearchCitation = Static<typeof ResearchCitationSchema>;

export const LeanEnvironmentConfigSchema = obj({
  projectRoot: shortText(), executable: shortText(), projectVersion: shortText(), toolVersion: shortText(),
  command: oneOf(["lean-file", "lake-build"]), entryFile: opt(shortText()), target: opt(shortText()),
  timeoutMs: int({ minimum: 100, maximum: 10 * 60 * 1000 }), maxOutputBytes: int({ minimum: 1024, maximum: 16 * 1024 * 1024 }),
});
export type LeanEnvironmentConfig = Static<typeof LeanEnvironmentConfigSchema>;

export const LeanDiagnosticSchema = obj({
  severity: oneOf(["error", "warning", "info", "unknown"]), message: shortText(), raw: shortText(),
  file: opt(nullable(shortText())), line: opt(nullable(int({ minimum: 1, maximum: 10_000_000 }))), column: opt(nullable(int({ minimum: 1, maximum: 10_000_000 }))),
});
export type LeanDiagnostic = Static<typeof LeanDiagnosticSchema>;

export const LeanVerificationSchema = obj({
  schemaVersion: lit(1), id: identifier(), workspaceId: identifier(), projectVersion: shortText(), inputDigest: digest(),
  command: oneOf(["lean-file", "lake-build"]), entryFile: opt(nullable(shortText())), target: opt(nullable(shortText())),
  toolVersion: shortText(), status: oneOf(["passed", "failed", "timed_out", "cancelled", "unavailable", "rejected"]),
  validity: oneOf(["current", "historical", "stale"]), diagnostics: arr(LeanDiagnosticSchema, { maxItems: 2048 }),
  outputDigest: opt(nullable(digest())), createdAt: timestamp(), updatedAt: timestamp(),
});
export type LeanVerification = Static<typeof LeanVerificationSchema>;

export const ResearchDocumentVersionSchema = obj({
  schemaVersion: lit(1), id: identifier(), documentId: identifier(), version: positiveVersion(), author: shortText(), body: longText(),
  createdAt: timestamp(), sections: opt(arr(obj({ id: identifier(), body: longText(), evidenceIds: arr(identifier(), { maxItems: 4096, uniqueItems: true }), citationIds: arr(identifier(), { maxItems: 4096, uniqueItems: true }), verificationState: VerificationStateSchema }), { maxItems: 4096 })), evidenceIds: arr(identifier(), { maxItems: 4096, uniqueItems: true }), citationIds: arr(identifier(), { maxItems: 4096, uniqueItems: true }),
  verificationState: VerificationStateSchema,
});
export type ResearchDocumentVersion = Static<typeof ResearchDocumentVersionSchema>;

export const ResearchDocumentSchema = obj({
  schemaVersion: lit(1), id: identifier(), workspaceId: identifier(), sessionId: opt(nullable(identifier())), title: shortText(), author: shortText(),
  version: positiveVersion(), versionIds: arr(identifier(), { minItems: 1, maxItems: 1024, uniqueItems: true }), status: oneOf(["draft", "published", "archived"]),
  createdAt: timestamp(), updatedAt: timestamp(), verificationState: VerificationStateSchema,
});
export type ResearchDocument = Static<typeof ResearchDocumentSchema>;

export const WorkbenchSchemas = {
  VerificationState: VerificationStateSchema, ToolStatus: ToolStatusSchema, ToolCapability: ToolCapabilitySchema,
  WorkbenchSession: WorkbenchSessionSchema, ResearchWorkspace: ResearchWorkspaceSchema, ResearchTask: ResearchTaskSchema,
  ResearchPlan: ResearchPlanSchema, ResearchEvidence: ResearchEvidenceSchema, ResearchCitation: ResearchCitationSchema,
  LeanEnvironmentConfig: LeanEnvironmentConfigSchema, LeanVerification: LeanVerificationSchema,
  ResearchDocument: ResearchDocumentSchema, ResearchDocumentVersion: ResearchDocumentVersionSchema,
} as const;

const validators = Object.fromEntries(Object.entries(WorkbenchSchemas).map(([name, schema]) => [name, compile(schema)]));
export function parseWorkbenchRecord<K extends keyof typeof WorkbenchSchemas>(kind: K, value: unknown): Static<(typeof WorkbenchSchemas)[K]> {
  const validator = validators[kind]!;
  if (!validator.check(value)) throw new Error(`${String(kind)}: ${JSON.stringify(validator.errors(value))}`);
  return structuredClone(value) as Static<(typeof WorkbenchSchemas)[K]>;
}
