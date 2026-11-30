import { arr, bool, compile, int, lit, map, nullable, num, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { assertJson, BranchSchema, ClaimRevisionSchema, JsonSchema, ProblemRevisionSchema, TaskSchema } from "./schemas.js";

const id = () => str({ minLength: 1, maxLength: 128, pattern: "^[A-Za-z0-9][A-Za-z0-9_.:-]*$" });
const text = () => str({ minLength: 1, maxLength: 100_000 });
const counter = () => int({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const version = () => int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const hash = () => str({ pattern: "^[a-f0-9]{64}$" });
const refs = () => arr(id(), { maxItems: 128, uniqueItems: true });
const texts = () => arr(text(), { maxItems: 128, uniqueItems: true });
const timestamp = () => str({ format: "date-time" });
const base = () => ({ schemaVersion: lit(1), id: id(), runId: id() });
const scoped = () => ({ ...base(), problemId: id(), branchId: id() });

export const ResourceLimitsSchema = obj({
  planningRounds: nullable(counter()), modelRequests: nullable(counter()), toolExecutions: nullable(counter()),
  tokens: nullable(counter()), timeMs: nullable(counter()), costUsd: nullable(num({ minimum: 0 })),
});
export const ResearchUsageSchema = obj({ planningRounds: counter(), modelRequests: counter(), toolExecutions: counter(), tokens: counter(), timeMs: num({ minimum: 0 }), costUsd: num({ minimum: 0 }) });
export const ResearchContextLimitsSchema = obj({
  maxBytes: int({ minimum: 1024, maximum: 64 * 1024 * 1024 }),
  maxRecords: int({ minimum: 1, maximum: 4096 }),
  readLimit: int({ minimum: 1, maximum: 50 }),
  maxReadsPerTask: int({ minimum: 1, maximum: 128 }),
  readTimeoutMs: int({ minimum: 1, maximum: 60000 }),
});
export const ResearchStorageLimitsSchema = obj({
  maxStorageBytes: nullable(counter()), minFreeBytes: counter(),
});
const localLimit = () => int({ minimum: 1, maximum: 2147483647 });
export const ResearchExecutionSchema = obj({
  mode: opt(oneOf(["continuous", "bounded"])), allowUnboundedSpend: opt(bool()),
  epoch: opt(obj({ planningRounds: opt(localLimit()), modelRequests: opt(localLimit()), toolExecutions: opt(localLimit()),
    activeTimeLimitMs: opt(localLimit()), maxRoleTurns: opt(localLimit()), maxOutputRepairs: opt(int({ minimum: 0, maximum: 16 })) })),
  maxActiveRoutes: opt(int({ minimum: 1, maximum: 32 })),
  context: opt(obj({ maxBytes: opt(int({ minimum: 1024, maximum: 64 * 1024 * 1024 })),
    maxRecords: opt(int({ minimum: 1, maximum: 4096 })), readLimit: opt(int({ minimum: 1, maximum: 50 })),
    maxReadsPerTask: opt(int({ minimum: 1, maximum: 128 })), readTimeoutMs: opt(int({ minimum: 1, maximum: 60000 })) })),
  storage: opt(obj({ maxStorageBytes: opt(nullable(counter())), minFreeBytes: opt(counter()) })),
  progressIntervalMs: opt(localLimit()), checkpointIntervalMs: opt(localLimit()), cleanupTimeoutMs: opt(localLimit()),
  cooldown: opt(obj({ baseMs: opt(int({ minimum: 60000, maximum: 2147483647 })), maxMs: opt(int({ minimum: 60000, maximum: 2147483647 })) })),
});
export const PricingAttestationSchema = obj({
  provider: lit("openai"), model: text(), source: text(), checkedAt: timestamp(), validUntil: timestamp(),
  input: num({ minimum: 0 }), cacheRead: num({ minimum: 0 }), cacheWrite: num({ minimum: 0 }),
  output: num({ minimum: 0 }), reasoning: num({ minimum: 0 }),
});
export const ResearchLifecycleSchema = oneOf([
  "created", "running", "waiting_retry", "awaiting_input", "awaiting_resource", "awaiting_capability",
  "pausing", "paused", "cancelling", "cancelled", "completed", "failed",
]);
export const RouteMethodSchema = oneOf(["direct", "cases", "lemma", "rewrite", "counterexample", "experiment", "construction", "other"]);
export const PublicReferenceSchema = obj({
  kind: oneOf(["problem", "branch", "task", "plan", "claim", "review", "attempt", "evidence", "route", "epoch", "note"]),
  id: id(), version: version(), sha256: hash(), validityGeneration: counter(),
});
export const ResearchEpochSchema = obj({
  ...scoped(), number: version(), routeId: id(),
  phase: oneOf(["created", "planning", "executing", "reviewing", "checkpoint", "completed", "interrupted"]),
  planId: nullable(id()), openedAt: timestamp(), closedAt: nullable(timestamp()),
  planningRounds: counter(), modelRequests: counter(), toolExecutions: counter(), activeMs: counter(),
});
export const ResearchRouteSchema = obj({
  ...scoped(), problemVersion: version(), goal: text(), method: RouteMethodSchema, parameters: JsonSchema,
  assumptions: texts(), dependsOn: refs(), fingerprint: hash(),
  status: oneOf(["ready", "active", "cooling", "blocked", "exhausted", "satisfied"]),
  reason: text(), parentRouteId: nullable(id()), reopenCondition: nullable(text()),
  createdOrdinal: counter(), lastSelectedOrdinal: counter(), attempts: counter(), stagnantRounds: counter(),
  nextWakeAt: nullable(timestamp()), lastProgressAt: nullable(timestamp()),
});
export const AgendaItemSchema = obj({
  ...scoped(), routeId: id(), obligation: text(), dependsOn: refs(), sourceRefs: arr(PublicReferenceSchema, { maxItems: 128 }),
  status: oneOf(["ready", "active", "blocked", "satisfied"]), priority: int({ minimum: 0, maximum: 100 }),
  createdOrdinal: counter(), lastSelectedOrdinal: counter(),
});
export const ProgressDeltaSchema = obj({
  ...scoped(), epochId: id(), routeId: id(), newEvidenceIds: refs(), establishedClaimIds: refs(),
  resolvedObligations: texts(), refutationIds: refs(), remainingObligations: texts(), substantive: bool(),
});
export const PublicResearchNoteSchema = obj({
  ...scoped(), epochId: id(), routeId: id(), authorTaskId: id(),
  category: oneOf(["derivation", "experiment", "failure", "gap", "next_step", "summary"]),
  summary: text(), scope: text(), sourceRefs: arr(PublicReferenceSchema, { minItems: 1, maxItems: 128 }),
  validityGeneration: counter(), createdAt: timestamp(),
});
export const ResearchBlockerSchema = obj({
  ...base(), kind: oneOf(["input", "resource", "capability", "configuration", "integrity"]),
  reason: text(), requiredAction: text(), affectedIds: refs(), sourceRefs: arr(PublicReferenceSchema, { maxItems: 128 }),
  createdAt: timestamp(),
});
export const ResourceGrantSchema = obj({
  schemaVersion: lit(1), grantId: id(), runId: id(), expectedVersion: counter(),
  budget: opt(obj({ global: ResourceLimitsSchema, branch: ResourceLimitsSchema })),
  activeTimeLimitMs: opt(nullable(version())), deadline: opt(nullable(timestamp())),
  context: opt(ResearchContextLimitsSchema), storage: opt(ResearchStorageLimitsSchema), pricing: opt(PricingAttestationSchema),
});

/** 热 head 只保存常数大小的游标与计数；公开工作集另按容量装载。 */
const researchHeadFields = {
  schemaVersion: lit(2), runId: id(), stateVersion: counter(), identity: JsonSchema,
  execution: lit("continuous"), lifecycle: ResearchLifecycleSchema,
  mathematicalOutcome: oneOf(["unresolved", "partial", "established", "refuted"]),
  terminationReason: nullable(text()), suspensionReason: nullable(text()), rootProblemId: id(),
  epochNumber: counter(), currentEpochId: nullable(id()), selectionOrdinal: counter(), controlVersion: counter(),
  validityGeneration: counter(), authorizationVersion: counter(), configurationDigest: hash(),
  lastCommitHash: hash(), nextWakeAt: nullable(timestamp()), lastProgressAt: nullable(timestamp()),
  clock: obj({ activeMs: counter(), runningSince: nullable(counter()) }),
  counts: obj({ records: counter(), revisions: counter(), epochs: counter(), routes: counter(), tasks: counter(), claims: counter(), evidence: counter() }),
};
export const ResearchHeadSchema = obj(researchHeadFields);
export const ResearchSnapshotSchema = obj({
  ...researchHeadFields,
  originalProblem: ProblemRevisionSchema,
  branches: arr(BranchSchema, { maxItems: 64 }), tasks: arr(TaskSchema, { maxItems: 128 }),
  claims: arr(ClaimRevisionSchema, { maxItems: 128 }), routes: arr(ResearchRouteSchema, { maxItems: 128 }),
  notes: arr(PublicResearchNoteSchema, { maxItems: 128 }), blockers: arr(ResearchBlockerSchema, { maxItems: 32 }),
  usage: obj({ global: ResearchUsageSchema, currentEpoch: ResearchUsageSchema }),
  history: obj({ count: counter(), cursor: nullable(str({ minLength: 1, maxLength: 2048 })) }),
  remainingObligations: texts(), coverageTruncated: bool(), validityPending: bool(),
});

export const researchSchemas = {
  ResearchEpoch: ResearchEpochSchema, ResearchRoute: ResearchRouteSchema, AgendaItem: AgendaItemSchema,
  ProgressDelta: ProgressDeltaSchema, PublicResearchNote: PublicResearchNoteSchema,
  ResearchBlocker: ResearchBlockerSchema, ResourceGrant: ResourceGrantSchema,
  ResearchHead: ResearchHeadSchema, ResearchSnapshot: ResearchSnapshotSchema,
};
export type ResearchEpoch = Static<typeof ResearchEpochSchema>;
export type ResearchRoute = Static<typeof ResearchRouteSchema>;
export type AgendaItem = Static<typeof AgendaItemSchema>;
export type ProgressDelta = Static<typeof ProgressDeltaSchema>;
export type PublicResearchNote = Static<typeof PublicResearchNoteSchema>;
export type PublicReference = Static<typeof PublicReferenceSchema>;
export type ResearchBlocker = Static<typeof ResearchBlockerSchema>;
export type ResourceGrant = Static<typeof ResourceGrantSchema>;
export type ResearchHead = Static<typeof ResearchHeadSchema>;
export type ResearchSnapshot = Static<typeof ResearchSnapshotSchema>;
export type ResearchRecords = { [K in keyof typeof researchSchemas]: Static<(typeof researchSchemas)[K]> };
const validators = Object.fromEntries(Object.entries(researchSchemas).map(([name, schema]) => [name, compile(schema)]));

export function parseResearchRecord<K extends keyof ResearchRecords>(kind: K, value: unknown): ResearchRecords[K] {
  assertJson(value);
  const validator = validators[kind]!;
  if (!validator.check(value)) throw new Error(`${kind}: ${JSON.stringify(validator.errors(value))}`);
  if (kind === "ResourceGrant" && !["budget", "activeTimeLimitMs", "deadline", "context", "storage", "pricing"].some(k => k in (value as object))) throw new Error("ResourceGrant: empty amendment");
  if (kind === "ProgressDelta") {
    const progress = value as ProgressDelta;
    if (progress.substantive !== [progress.newEvidenceIds, progress.establishedClaimIds, progress.resolvedObligations, progress.refutationIds].some(ids => ids.length > 0)) throw new Error("ProgressDelta: activity is not substantive progress");
  }
  return structuredClone(value) as ResearchRecords[K];
}

export function validateResearchScope(record: { runId: string; problemId?: string; branchId?: string }, scope: { runId: string; problemId?: string; branchId?: string }) {
  for (const key of ["runId", "problemId", "branchId"] as const) if (record[key] !== undefined && record[key] !== scope[key]) throw new Error(`Research scope mismatch: ${key}`);
}
