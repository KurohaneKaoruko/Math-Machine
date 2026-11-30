import { randomUUID } from "node:crypto";
import { arr, compile, int, obj, oneOf, opt, str, union, type Static } from "@earendil-works/pi-schema";
import { JsonSchema, type Role } from "../domain/schemas.js";
import { PublicReferenceSchema, type PublicReference } from "../domain/research.js";
import { ResearchStore, type ResearchRecord } from "../storage/research-store.js";
import { domainMetadataId } from "../storage/domain-keys.js";
import type { ToolRegistry, ToolScope } from "../tools/registry.js";
import { digest } from "../storage/store.js";
import { reserveResearch, settleResearch } from "./budget.js";
import { readAuthorization } from "./authorization.js";
import { inPublicScope } from "./references.js";
import { publicSourceStatus } from "./public-current.js";
import { requireResearchTask } from "./task-identity.js";
import { describePublicSource } from "./notes.js";
import { researchBoundary } from "./boundary.js";

const pageKinds = ["task", "plan", "claim", "review", "attempt", "evidence", "route", "epoch", "note"] as const;
export const ResearchReadSchema = obj({ problemId: str({ minLength: 1, maxLength: 128 }), branchId: str({ minLength: 1, maxLength: 128 }),
  query: union([obj({ references: arr(PublicReferenceSchema, { minItems: 1, maxItems: 50 }) }), obj({ kind: oneOf(pageKinds), cursor: opt(str({ minLength: 1, maxLength: 4096 })), limit: int({ minimum: 1, maximum: 50 }) })]) });
type ReadInput = Static<typeof ResearchReadSchema>;
export const RESEARCH_READ_KINDS: Record<Role, readonly PublicReference["kind"][]> = {
  orchestrator: ["problem", "branch", ...pageKinds],
  solver: ["problem", "branch", "task", "plan", "claim", "review", "evidence", "route", "note"],
  skeptic: ["problem", "branch", "task", "claim", "review", "evidence", "note"],
  verifier: ["problem", "branch", "task", "claim", "review", "evidence", "note"],
};
export class ResearchReadLimitError extends Error { readonly reason = "research_read_limit"; }
/** 所有字段均为公开数学产物；尝试只暴露失败元数据，不返回模型消息或会话。 */
export function publicResearchData(record: ResearchRecord) {
  if (record.kind === "attempt") return { id: record.id, summary: describePublicSource(record), executionStatus: record.data.executionStatus, kind: record.data.kind, origin: record.data.origin };
  const keys: Partial<Record<ResearchRecord["kind"], string[]>> = {
    problem: ["schemaVersion", "id", "runId", "version", "original", "assumptions", "operation", "expression", "rhs", "predicate", "variable", "domain", "goal", "parentId", "interpretation"],
    branch: ["schemaVersion", "id", "runId", "problemId", "version", "assumptions", "coverage", "validityStatus"],
    task: ["id", "runId", "problemId", "branchId", "role", "goal", "expectedOutput", "inputVersion", "dependsOn", "inputEvidenceIds", "outputIds", "executionStatus", "taskOutcome"],
    plan: ["id", "runId", "problemId", "branchId", "version", "parentId", "reason", "taskIds"],
    claim: ["schemaVersion", "id", "runId", "problemId", "branchId", "version", "parentId", "scope", "statement", "derivation", "conditions", "kind", "evidenceIds", "dependsOn", "reviewIds", "coverage", "verificationMethod", "validityStatus"],
    evidence: ["schemaVersion", "id", "runId", "problemId", "branchId", "tool", "toolVersion", "parameters", "result", "sha256", "coverage", "verificationMethod", "validityStatus"],
    review: ["id", "runId", "problemId", "branchId", "claimId", "claimVersion", "authorTaskId", "role", "verdict", "checkedObligations", "gaps", "suggestions", "counterexampleEvidenceIds", "inputDigest"],
    route: ["id", "runId", "problemId", "branchId", "problemVersion", "goal", "method", "parameters", "assumptions", "dependsOn", "status", "reason", "parentRouteId", "reopenCondition", "attempts", "stagnantRounds", "nextWakeAt", "lastProgressAt"],
    epoch: ["id", "runId", "problemId", "branchId", "number", "routeId", "phase", "planId", "openedAt", "closedAt", "planningRounds", "modelRequests", "toolExecutions", "activeMs"],
    note: ["id", "runId", "problemId", "branchId", "epochId", "routeId", "category", "summary", "sourceRefs", "scope", "validityGeneration", "createdAt"],
  };
  const allowed = keys[record.kind]; if (!allowed) throw new Error("Forbidden research read record kind");
  return Object.fromEntries(allowed.filter(key => record.data[key] !== undefined).map(key => [key, record.data[key]]));
}
export async function executeResearchRead(store: ResearchStore, input: ReadInput, scope: ToolScope, clock = () => performance.now()) {
  if (!compile(ResearchReadSchema).check(input)) throw new Error("Invalid research_read arguments; paths, SQL and private fields are forbidden");
  scope.signal?.throwIfAborted();
  const current = store.readView(view => {
    const task = view.get("task", scope.taskId)?.data; if (!task) throw new Error("Missing research read task");
    const context = { head: view.head(), get: view.get }, identity = requireResearchTask(context, task, scope.validityGeneration);
    if (scope.runId !== context.head.runId || input.problemId !== task.problemId || input.branchId !== task.branchId || scope.problemId !== task.problemId || scope.branchId !== task.branchId || !task.allowedTools.includes("research_read") || !scope.allowedTools.includes("research_read") || digest([...scope.assumptions].sort()) !== digest([...identity.branch.assumptions].sort())) throw new Error("Research read task/branch permission denied");
    const config = view.get("configuration", "configuration")?.data.config;
    if (config?.permissions && !config.permissions[task.role]?.includes("research_read")) throw new Error("Research read role permission denied");
    const kinds = "references" in input.query ? input.query.references.map(ref => ref.kind) : [input.query.kind];
    if (kinds.some(kind => !RESEARCH_READ_KINDS[task.role as Role].includes(kind))) throw new Error("Research read role kind whitelist denied");
    return { ...identity, policy: readAuthorization(context).policy, generation: context.head.validityGeneration };
  });
  const policy = current.policy.context, countKey = domainMetadataId("researchReads", scope.taskId), activityId = `read-${randomUUID()}`, start = clock();
  const checkTime = () => { scope.signal?.throwIfAborted(); if (clock() - start > policy.readTimeoutMs) throw new ResearchReadLimitError("Research read timeout"); };
  const reservation = reserveResearch(store, { branchId: scope.branchId, epochId: current.binding.epochId, kind: "research_read", demand: { toolExecutions: 1, timeMs: policy.readTimeoutMs, costUsd: 0 } }, tx => {
    requireResearchTask(tx, current.task.data, current.generation);
    const before = tx.get("scope_status", countKey)?.data ?? { reads: 0, returnedBytes: 0 };
    const requested = "references" in input.query ? input.query.references.length : input.query.limit;
    if (before.reads >= policy.maxReadsPerTask || requested > policy.readLimit || before.returnedBytes >= policy.maxBytes) throw new ResearchReadLimitError("Research read per-task calls/page/bytes limit exceeded");
    tx.put("scope_status", countKey, { runId: scope.runId, taskId: scope.taskId, reads: before.reads + 1, returnedBytes: before.returnedBytes });
    tx.put("scope_status", activityId, { runId: scope.runId, problemId: scope.problemId, branchId: scope.branchId, taskId: scope.taskId, category: "research_read", status: "running", query: input.query }, 0);
  });
  try {
    await researchBoundary(scope.signal);
    checkTime();
    const scopeIds = { runId: scope.runId, problemId: scope.problemId, branchId: scope.branchId };
    const page = "references" in input.query ? null : store.history({ problemId: scope.problemId, branchId: scope.branchId, kind: input.query.kind, cursor: input.query.cursor, limit: input.query.limit });
    const result = store.readView(view => {
      const access = { head: view.head(), get: view.get }; requireResearchTask(access, current.task.data, current.generation);
      const records = "references" in input.query ? input.query.references.map(ref => {
        const record = view.version(ref.kind, ref.id, ref.version);
        if (!record || record.sha256 !== ref.sha256 || ref.validityGeneration > access.head.validityGeneration || !inPublicScope(record.data, ref.kind, scopeIds)) throw new Error("Missing or cross-scope research reference version");
        return record;
      }) : page!.records;
      const entries = records.map((record, index) => {
        checkTime(); if (!inPublicScope(record.data, record.kind as PublicReference["kind"], scopeIds)) throw new Error("Cross-scope research read result");
        const ref: PublicReference = "references" in input.query ? input.query.references[index]! : { kind: record.kind as PublicReference["kind"], id: record.id, version: record.revision, sha256: record.sha256, validityGeneration: access.head.validityGeneration };
        const status = publicSourceStatus(access, ref, scopeIds, current.policy.context.maxRecords);
        return { reference: ref, ...status, data: publicResearchData(record) };
      });
      return { entries, nextCursor: page?.nextCursor ?? null, stateVersion: page?.stateVersion ?? access.head.stateVersion, notice: "公开索引与历史，不提升数学结论等级；仅 current=true 的当前来源可用于新的依赖验证" };
    });
    await researchBoundary(scope.signal); checkTime(); const bytes = Buffer.byteLength(JSON.stringify(result), "utf8");
    settleResearch(store, reservation, { timeMs: Math.min(clock() - start, policy.readTimeoutMs), costUsd: 0 }, "actual_public_retrieval", tx => {
      requireResearchTask(tx, current.task.data, current.generation);
      const counts = tx.get("scope_status", countKey)!;
      if (counts.data.returnedBytes + bytes > policy.maxBytes) throw new ResearchReadLimitError("Research read cumulative returned bytes exceed task context capacity");
      tx.put("scope_status", countKey, { ...counts.data, returnedBytes: counts.data.returnedBytes + bytes }, counts.revision);
      const activity = tx.get("scope_status", activityId)!; tx.put("scope_status", activityId, { ...activity.data, status: "succeeded", returnedBytes: bytes, references: result.entries.map(entry => entry.reference) }, activity.revision);
      for (const entry of result.entries) if (entry.current && ["claim", "evidence", "note"].includes(entry.reference.kind)) tx.link("task", scope.taskId, "depends_on", entry.reference.kind, entry.reference.id);
    });
    return result;
  } catch (error) {
    settleResearch(store, reservation, { timeMs: Math.min(Math.max(0, clock() - start), policy.readTimeoutMs), costUsd: 0 }, "failed_public_retrieval", tx => { const activity = tx.get("scope_status", activityId)!; tx.put("scope_status", activityId, { ...activity.data, status: scope.signal?.aborted ? "cancelled" : "failed", error: String(error) }, activity.revision); });
    throw error;
  }
}
export function registerResearchRead(store: ResearchStore, registry: ToolRegistry) {
  registry.register({ id: "research_read", version: "1", description: "按版本引用或分页只读检索当前语义分支的公开产物；不能读取文件、SQL 或私有会话，不产生数学 Evidence。", inputSchema: ResearchReadSchema, outputSchema: JsonSchema,
    domains: ["public research records"], permissions: { network: false, files: [] }, verificationMethod: "none", replay: "safe", execute: (args, scope) => executeResearchRead(store, args, scope) });
}
