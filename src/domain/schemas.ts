import {
  arr, bool, compile, int, lit, map, nullable, nul, num, obj, oneOf, opt,
  recursive, str, union, type Static,
} from "@earendil-works/pi-schema";

const id = () => str({ minLength: 1, maxLength: 128, pattern: "^[A-Za-z0-9][A-Za-z0-9_.:-]*$" });
const text = () => str({ minLength: 1, maxLength: 100_000 });
const texts = () => arr(text(), { maxItems: 1024 });
const refs = () => arr(id(), { maxItems: 1024, uniqueItems: true });
const version = () => int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const base = () => ({ schemaVersion: lit(1), id: id(), runId: id() });
const scoped = () => ({ ...base(), problemId: id(), branchId: id() });

export const RoleSchema = oneOf(["orchestrator", "solver", "skeptic", "verifier"]);
export type Role = Static<typeof RoleSchema>;
export const ExecutionStatusSchema = oneOf([
  "pending", "blocked", "running", "succeeded", "failed", "timed_out", "cancelled", "unknown",
]);
export const TaskOutcomeSchema = oneOf([
  "none", "candidate_submitted", "established", "refuted", "partial", "unresolved", "unavailable",
]);
export const ClaimKindSchema = oneOf(["candidate", "observation", "conjecture", "open_question", "established"]);
export const VerificationMethodSchema = oneOf(["none", "empirical", "exact-check", "formal"]);
export const ReviewStatusSchema = oneOf(["pending", "accepted", "rejected", "inconclusive"]);
export const ValidityStatusSchema = oneOf(["current", "stale", "withdrawn"]);

export const DomainSchema = obj({
  kind: oneOf(["integer", "rational", "real", "complex", "finite", "unspecified"]),
  values: opt(arr(str({ maxLength: 1024 }), { maxItems: 20_000, uniqueItems: true })),
});
export type Domain = Static<typeof DomainSchema>;

export type Expression =
  | { kind: "integer"; value: string }
  | { kind: "rational"; numerator: string; denominator: string }
  | { kind: "symbol"; name: string }
  | { kind: "constant"; name: "i" }
  | { kind: "operation"; op: "add" | "multiply" | "divide" | "power" | "negate"; args: Expression[] };

const integerText = () => str({ pattern: "^-?(0|[1-9][0-9]*)$", maxLength: 1025 });
export const ExpressionSchema = recursive<Expression>("urn:math-machine:expression:v1", self => union([
  obj({ kind: lit("integer"), value: integerText() }),
  obj({ kind: lit("rational"), numerator: integerText(), denominator: str({ pattern: "^-?[1-9][0-9]*$", maxLength: 1024 }) }),
  obj({ kind: lit("symbol"), name: str({ pattern: "^[A-Za-z][A-Za-z0-9_]{0,31}$" }) }),
  obj({ kind: lit("constant"), name: lit("i") }),
  obj({ kind: lit("operation"), op: oneOf(["add", "multiply", "divide", "power", "negate"]), args: arr(self, { minItems: 1, maxItems: 32 }) }),
]));

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export const JsonSchema = recursive<JsonValue>("urn:math-machine:json:v1", self => union([
  nul(), bool(), num(), str(), arr(self), map(self),
]));

export const PredicateSchema = union([
  obj({ kind: lit("prime"), expression: ExpressionSchema }),
  obj({ kind: oneOf(["equal", "not_equal", "less_than", "less_equal"]), left: ExpressionSchema, right: ExpressionSchema }),
]);

export const ProblemRevisionSchema = obj({
  ...base(), version: version(), parentId: opt(id()), original: text(),
  mode: oneOf(["solve", "research"]), source: oneOf(["user", "model_interpretation", "clarification"]),
  variables: map(DomainSchema),
  quantifiers: arr(obj({ variable: id(), kind: oneOf(["forall", "exists", "exists_unique"]), domain: DomainSchema }), { maxItems: 64 }),
  assumptions: texts(), degeneracies: texts(), ambiguities: texts(),
  goal: obj({ kind: oneOf(["one", "all", "exists", "unique", "prove", "disprove", "construct", "explore"]), statement: text(), obligations: texts() }),
  expression: opt(ExpressionSchema), rhs: opt(ExpressionSchema),
  predicate: opt(PredicateSchema), premises: opt(arr(PredicateSchema, { maxItems: 16 })),
  searchRange: opt(obj({ start: int({ minimum: -1000000, maximum: 1000000 }), end: int({ minimum: -1000000, maximum: 1000000 }) })),
  parameters: opt(map(DomainSchema)), parameterAssumptions: opt(map(oneOf(["zero", "nonzero"]))),
  operation: oneOf(["equation", "identity", "predicate", "construction", "prose"]),
});
export type ProblemRevision = Static<typeof ProblemRevisionSchema>;

export const BranchSchema = obj({
  ...base(), problemId: id(), version: version(), parentId: opt(id()),
  assumptions: texts(), coverage: oneOf(["pending", "complete", "partial", "uncovered"]),
  validityStatus: ValidityStatusSchema,
});
export type Branch = Static<typeof BranchSchema>;

export const TaskSchema = obj({
  ...scoped(), role: RoleSchema, goal: text(), planId: id(),
  dependsOn: refs(), inputVersion: version(), inputDigest: str({ pattern: "^[a-f0-9]{64}$" }),
  inputEvidenceIds: refs(), allowedTools: refs(), expectedOutput: text(),
  executionStatus: ExecutionStatusSchema, taskOutcome: TaskOutcomeSchema,
  attemptIds: refs(), outputIds: refs(),
});
export type Task = Static<typeof TaskSchema>;

export const PlanRevisionSchema = obj({
  ...scoped(), version: version(), parentId: opt(id()), taskIds: refs(), reason: text(),
});
export type PlanRevision = Static<typeof PlanRevisionSchema>;

export const CoverageSchema = obj({
  problemVersion: version(), domain: text(), checkedObligations: texts(),
  missingObligations: texts(), complete: bool(),
});

export const ClaimRevisionSchema = obj({
  ...scoped(), version: version(), parentId: opt(id()), authorTaskId: id(),
  statement: text(), derivation: texts(), conditions: texts(),
  scope: oneOf(["original_goal", "lemma"]), kind: ClaimKindSchema,
  dependsOn: refs(), evidenceIds: refs(), reviewIds: refs(),
  verificationMethod: VerificationMethodSchema, coverage: CoverageSchema,
  reviewStatus: ReviewStatusSchema, validityStatus: ValidityStatusSchema,
});
export type ClaimRevision = Static<typeof ClaimRevisionSchema>;

export const ReviewSchema = obj({
  ...scoped(), authorTaskId: id(), claimId: id(), claimVersion: version(),
  verdict: oneOf(["accepted", "rejected", "inconclusive"]),
  checkedObligations: texts(), gaps: texts(), suggestions: texts(), counterexampleEvidenceIds: refs(),
});
export type Review = Static<typeof ReviewSchema>;

export const EvidenceSchema = obj({
  ...scoped(), attemptId: id(), sourceTaskId: id(), tool: id(), toolVersion: text(),
  artifactPath: text(), sha256: str({ pattern: "^[a-f0-9]{64}$" }),
  parameters: JsonSchema, result: JsonSchema,
  verificationMethod: VerificationMethodSchema, coverage: CoverageSchema,
  validityStatus: ValidityStatusSchema,
});
export type Evidence = Static<typeof EvidenceSchema>;

export const ExecutionAttemptSchema = obj({
  ...scoped(), taskId: id(), kind: oneOf(["model", "math_tool", "domain_tool"]),
  origin: oneOf(["live", "mock", "real_tool"]), key: text(),
  executionStatus: ExecutionStatusSchema, replay: oneOf(["safe", "never"]),
  parameters: JsonSchema, output: opt(JsonSchema),
  startedAt: text(), finishedAt: opt(text()), durationMs: opt(num({ minimum: 0 })),
  inputTokens: opt(int({ minimum: 0 })), outputTokens: opt(int({ minimum: 0 })),
  usageKnown: bool(), costUsd: nullable(num({ minimum: 0 })),
  reservedCostUsd: nullable(num({ minimum: 0 })), error: opt(text()),
});
export type ExecutionAttempt = Static<typeof ExecutionAttemptSchema>;

export const schemas = {
  ProblemRevision: ProblemRevisionSchema, Branch: BranchSchema, Task: TaskSchema,
  PlanRevision: PlanRevisionSchema, ClaimRevision: ClaimRevisionSchema,
  Review: ReviewSchema, Evidence: EvidenceSchema, ExecutionAttempt: ExecutionAttemptSchema,
};
export type Records = {
  ProblemRevision: ProblemRevision; Branch: Branch; Task: Task; PlanRevision: PlanRevision;
  ClaimRevision: ClaimRevision; Review: Review; Evidence: Evidence; ExecutionAttempt: ExecutionAttempt;
};
const validators = Object.fromEntries(Object.entries(schemas).map(([name, schema]) => [name, compile(schema)]));

/** 保证公开 API 数据可安全落为 JSON；禁止循环、NaN、原型对象或过深输入。 */
export function assertJson(value: unknown): asserts value is JsonValue {
  let nodes = 0;
  const ancestors = new Set<object>();
  const visit = (item: unknown, depth: number): void => {
    if (++nodes > 100_000 || depth > 64) throw new Error("JSON input exceeds complexity limit");
    if (item === null || typeof item === "string" || typeof item === "boolean") return;
    if (typeof item === "number" && Number.isFinite(item)) return;
    if (typeof item !== "object") throw new Error("Expected finite JSON value");
    if (ancestors.has(item)) throw new Error("Cyclic JSON input");
    if (!Array.isArray(item) && ![Object.prototype, null].includes(Object.getPrototypeOf(item))) {
      throw new Error("Expected plain JSON object");
    }
    ancestors.add(item);
    for (const key of Object.keys(item)) {
      const descriptor = Object.getOwnPropertyDescriptor(item, key)!;
      if (!("value" in descriptor)) throw new Error("JSON accessors are not allowed");
      if (["__proto__", "constructor", "prototype"].includes(key)) throw new Error("Unsafe JSON key");
      visit(descriptor.value, depth + 1);
    }
    ancestors.delete(item);
  };
  visit(value, 0);
}

export function parseRecord<K extends keyof Records>(kind: K, value: unknown): Records[K] {
  assertJson(value);
  const validator = validators[kind]!;
  if (!validator.check(value)) {
    throw new Error(`${kind}: ${JSON.stringify(validator.errors(value))}`);
  }
  return structuredClone(value) as Records[K];
}

export type ReferenceTarget = { id: string; runId: string; branchId?: string; problemId?: string };
const singleReferences = ["problemId", "branchId", "parentId", "planId", "authorTaskId", "sourceTaskId", "taskId", "claimId", "attemptId"];
const multipleReferences = ["dependsOn", "inputEvidenceIds", "taskIds", "outputIds", "attemptIds", "evidenceIds", "reviewIds", "counterexampleEvidenceIds"];

/** 结构校验之后另验引用；数学条件蕴含和证据当前性由验证门禁负责。 */
export function validateReferences<T extends ReferenceTarget>(record: T, index: ReadonlyMap<string, ReferenceTarget>): void {
  const data = record as unknown as Record<string, unknown>;
  const references = [
    ...singleReferences.flatMap(key => typeof data[key] === "string" ? [data[key] as string] : []),
    ...multipleReferences.flatMap(key => Array.isArray(data[key]) ? data[key] as string[] : []),
  ];
  for (const ref of references) {
    const target = index.get(ref);
    if (!target || target.runId !== record.runId) throw new Error(`Invalid or cross-run reference: ${ref}`);
    if (ref === record.id) throw new Error(`Self reference: ${ref}`);
    if (record.branchId && target.branchId && record.branchId !== target.branchId) {
      throw new Error(`Incompatible branch reference: ${ref}`);
    }
    if (record.problemId && target.problemId && record.problemId !== target.problemId) {
      throw new Error(`Different problem revision reference: ${ref}`);
    }
  }
}

export function exportSchemas(): Record<string, Record<string, unknown>> {
  return Object.fromEntries(Object.entries(schemas).map(([name, schema]) => [name, {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: `urn:math-machine:${name}:v1`,
    ...structuredClone(schema),
  }]));
}
