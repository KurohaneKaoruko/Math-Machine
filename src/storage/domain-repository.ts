import { RunStore, digest } from "./store.js";
import { ResearchStore, type RecordKind, type ResearchTransaction } from "./research-store.js";
import { invalidateState } from "../verification/invalidation.js";
import { validateProofGraph } from "../verification/graph.js";
import { domainMetadataId } from "./domain-keys.js";
import { assertResearchValidity, queueResearchInvalidation } from "../research/validity.js";
export { domainMetadataId } from "./domain-keys.js";

export type DomainStore = RunStore | ResearchStore;
export type DomainKind = "problem" | "branch" | "task" | "plan" | "claim" | "review" | "attempt" | "evidence";
export interface DomainEntry<T = any> { data: T; version: string | null }
type Metadata = "planNodes" | "taskTargets" | "answers" | "lemmaGoals" | "reviewWitnesses" | "researchEntries" | "refutations" | "conflicts" | "acceptance" | "candidateKeys";
export interface DomainRepository {
  tools: readonly string[];
  runId: string; maxRecords: number;
  rootProblemId: string;
  validityGeneration: number;
  assertValidity(expectedGeneration?: number): void;
  get<T = any>(kind: DomainKind, id: string): DomainEntry<T> | null;
  put(kind: DomainKind, id: string, data: any, expectedVersion: string | null): void;
  action(key: string): { outputId: string } | null;
  saveAction(key: string, outputId: string): void;
  currentPlan(branchId: string): DomainEntry | null;
  setCurrentPlan(branchId: string, planId: string): void;
  permission(role: string): string[];
  staleTask(taskId: string): boolean;
  metadata(name: Metadata, id: string, value: any): void;
  readMetadata(name: Metadata, id: string): any;
  fingerprint(value: string, claimId: string): void;
  artifact(path: string, sha256: string): { path: string; sha256: string; bytes: number } | null;
  link(fromKind: DomainKind, fromId: string, toKind: DomainKind, toId: string): void;
  invalidate(rootId: string, reason: string): void;
}
export type DomainReader = Pick<DomainRepository, "runId" | "maxRecords" | "rootProblemId" | "validityGeneration" | "assertValidity" | "get" | "artifact" | "readMetadata" | "staleTask">;
const arrays: Record<DomainKind, string> = { problem: "problems", branch: "branches", task: "tasks", plan: "plans", claim: "claims", review: "reviews", attempt: "attempts", evidence: "evidence" };
const auxiliary: Partial<Record<Metadata, RecordKind>> = { answers: "answer", lemmaGoals: "lemma_goal", reviewWitnesses: "review_witnesses" };
const metadataId = domainMetadataId;
export class DomainCapacityError extends Error { readonly reason = "context_capacity"; }

function legacyRepository(state: any): DomainRepository {
  const get = (kind: DomainKind, id: string): DomainEntry | null => {
    const value = (state[arrays[kind]] ?? []).find((r: any) => r.id === id);
    return value ? { data: structuredClone(value), version: digest(value) } : null;
  };
  return {
    tools: ["math_calculate"], runId: state.runId, maxRecords: Infinity, rootProblemId: state.problems?.[0]?.id, validityGeneration: 0, assertValidity() {}, get,
    put: (kind, id, data, expected) => {
      if ((get(kind, id)?.version ?? null) !== expected) throw new Error(`Domain record version conflict: ${kind}/${id}`);
      const rows = state[arrays[kind]] ??= [], index = rows.findIndex((r: any) => r.id === id);
      if (index < 0) rows.push(structuredClone(data)); else rows[index] = structuredClone(data);
    },
    action: key => state.actions?.find((a: any) => a.key === key) ?? null,
    saveAction: (key, outputId) => { (state.actions ??= []).push({ key, outputId }); },
    currentPlan: branchId => { const plan = (state.plans ?? []).filter((p: any) => p.branchId === branchId).at(-1); return plan ? get("plan", plan.id) : null; },
    setCurrentPlan() {},
    permission: role => state.permissions?.[role] ?? ["math_calculate"],
    staleTask: id => (state.staleTaskIds ?? []).includes(id),
    metadata: (name, id, value) => {
      if (["researchEntries", "refutations", "conflicts"].includes(name)) {
        (state[name] ??= []).push(structuredClone(value));
        if (name === "refutations" && value.global) { state.refutedProblemIds ??= []; if (!state.refutedProblemIds.includes(value.problemId)) state.refutedProblemIds.push(value.problemId); }
      }
      else if (name === "acceptance") { state.acceptedClaimIds ??= []; if (!state.acceptedClaimIds.includes(id)) state.acceptedClaimIds.push(id); }
      else (state[name] ??= {})[id] = structuredClone(value);
    },
    readMetadata: (name, id) => state[name]?.[id] ?? null,
    fingerprint: (fingerprint, claimId) => {
      const rows = state.candidateFingerprints ??= [], prior = rows.find((row: any) => row.fingerprint === fingerprint);
      if (prior) { prior.count++; prior.claimIds.push(claimId); } else rows.push({ fingerprint, count: 1, claimIds: [claimId] });
    },
    artifact: (path, sha256) => state.artifacts?.find((ref: any) => ref.path === path && ref.sha256 === sha256) ?? null,
    link() {},
    invalidate: (rootId, reason) => { invalidateState(state, [rootId], reason); },
  };
}

function indexedRepository(tx: ResearchTransaction) {
  const writes = new Map<string, { kind: RecordKind; id: string; data: any; revision: number; version: string | null }>();
  const links: [DomainKind, string, DomainKind, string][] = [];
  const invalidations: { id: string; reason: string }[] = [];
  const get = (kind: RecordKind, id: string): DomainEntry | null => {
    const pending = writes.get(`${kind}/${id}`); if (pending) return { data: structuredClone(pending.data), version: pending.version };
    const value = tx.get(kind, id); return value ? { data: value.data, version: value.sha256 } : null;
  };
  const put = (kind: RecordKind, id: string, data: any, expectedVersion: string | null) => {
    if ((get(kind, id)?.version ?? null) !== expectedVersion) throw new Error(`Domain record version conflict: ${kind}/${id}`);
    const key = `${kind}/${id}`, prior = writes.get(key), saved = prior ? null : tx.get(kind, id);
    writes.set(key, { kind, id, data: structuredClone(data), revision: prior?.revision ?? saved?.revision ?? 0, version: expectedVersion });
  };
  const putMetadata = (name: string, id: string, value: any) => { const key = metadataId(name, id), previous = get("scope_status", key); put("scope_status", key, { runId: tx.head.runId, name, key: id, value }, previous?.version ?? null); };
  const setting = (key: string) => get("configuration", "configuration")?.data.config?.[key];
  const repository: DomainRepository = {
    tools: ["math_calculate", "research_read"], runId: tx.head.runId, maxRecords: tx.get("authorization", `authorization-${tx.head.authorizationVersion}`)?.data.policy.context.maxRecords ?? 128, rootProblemId: tx.head.rootProblemId,
    validityGeneration: tx.head.validityGeneration, assertValidity: generation => assertResearchValidity(tx, generation),
    get, put,
    action: key => get("action", key)?.data ?? null,
    saveAction: (key, outputId) => { put("action", key, { key, outputId }, null); },
    currentPlan: branchId => { const id = get("scope_status", metadataId("planHead", branchId))?.data.value; return id ? get("plan", id) : null; },
    setCurrentPlan: (branchId, planId) => { putMetadata("planHead", branchId, planId); },
    permission: role => setting("permissions")?.[role] ?? ["math_calculate", "research_read"],
    staleTask: id => get("scope_status", metadataId("staleTask", id))?.data.value === true,
    metadata: (name, id, value) => {
      const kind = auxiliary[name];
      if (kind) put(kind, id, value, get(kind, id)?.version ?? null); else putMetadata(name, id, value);
    },
    readMetadata: (name, id) => { const kind = auxiliary[name]; return kind ? get(kind, id)?.data ?? null : get("scope_status", metadataId(name, id))?.data.value ?? null; },
    fingerprint: (value, claimId) => { const previous = get("fingerprint", value); put("fingerprint", value, { fingerprint: value, count: (previous?.data.count ?? 0) + 1, lastClaimId: claimId }, previous?.version ?? null); },
    artifact: (path, sha256) => { const ref = get("artifact", `artifact-${sha256}`)?.data; return ref?.path === path && ref.sha256 === sha256 ? ref : null; },
    link: (fromKind, fromId, toKind, toId) => { links.push([fromKind, fromId, toKind, toId]); },
    invalidate: (rootId, reason) => {
      const entry = get("claim", rootId); if (!entry) throw new Error("Missing invalidation root");
      put("claim", rootId, { ...entry.data, validityStatus: "stale" }, entry.version);
      const branch = get("branch", entry.data.branchId);
      if (branch?.data.validityStatus === "current") put("branch", branch.data.id, { ...branch.data, coverage: "partial" }, branch.version);
      invalidations.push({ id: rootId, reason });
    },
  };
  return { repository, flush() {
    for (const write of writes.values()) tx.put(write.kind, write.id, write.data, write.revision);
    for (const write of writes.values()) {
      if (write.kind === "claim" && write.revision === 0) {
        const epochId = tx.get("scope_status", metadataId("researchTask", write.data.authorTaskId))?.data.epochId;
        if (epochId) tx.link("epoch", epochId, "produced_claim", "claim", write.id);
      }
      if (write.kind === "scope_status" && write.data.name === "refutations" && tx.head.currentEpochId) tx.link("epoch", tx.head.currentEpochId, "produced_refutation", "scope_status", write.id);
    }
    for (const [fromKind, fromId, toKind, toId] of links) tx.link(fromKind, fromId, "depends_on", toKind, toId);
    for (const invalidation of invalidations) queueResearchInvalidation(tx, "claim", invalidation.id, invalidation.reason, { markRoot: false });
  } };
}

/** 验证与写入使用同一事务；schema 2 只提交显式 ID 及读取时的版本，不写回工作集。 */
export function domainTransaction<T>(store: DomainStore, type: string, payload: unknown, operation: (repository: DomainRepository) => T): T {
  if (store instanceof ResearchStore) return store.transact(type, payload, tx => researchDomainUnit(tx, operation)).result;
  let result!: T;
  store.update(type, payload, state => { validateProofGraph(state); result = operation(legacyRepository(state)); validateProofGraph(state); });
  return result;
}
export function researchDomainUnit<T>(tx: ResearchTransaction, operation: (repository: DomainRepository) => T): T {
  const { repository, flush } = indexedRepository(tx), result = operation(repository); flush(); return result;
}

export function domainRead<T>(store: DomainStore, operation: (repository: DomainReader) => T): T {
  if (store instanceof RunStore) return operation(legacyRepository(store.snapshot()));
  return store.readView(view => {
    const head = view.head();
    return operation({ runId: head.runId, rootProblemId: head.rootProblemId, maxRecords: view.get("authorization", `authorization-${head.authorizationVersion}`)?.data.policy.context.maxRecords ?? 128,
      validityGeneration: head.validityGeneration, assertValidity: generation => assertResearchValidity({ head, get: view.get }, generation),
      get: (kind, id) => { const record = view.get(kind, id); return record ? { data: record.data, version: record.sha256 } : null; },
      staleTask: id => view.get("scope_status", metadataId("staleTask", id))?.data.value === true,
      artifact: (path, sha256) => { const ref = view.get("artifact", `artifact-${sha256}`)?.data; return ref?.path === path && ref.sha256 === sha256 ? ref : null; },
      readMetadata: (name, id) => { const kind = auxiliary[name]; return kind ? view.get(kind, id)?.data ?? null : view.get("scope_status", metadataId(name, id))?.data.value ?? null; },
    });
  });
}

export function requireDomainTask(repository: DomainRepository, task: any) {
  repository.assertValidity();
  const stored = repository.get("task", task.id);
  if (!stored || stored.data.runId !== repository.runId || repository.staleTask(task.id) || ["runId", "branchId", "problemId", "role", "inputDigest", "inputVersion"].some(key => stored.data[key] !== task[key])) throw new Error("Invalid or stale submitting task identity");
  const problem = repository.get("problem", task.problemId), branch = repository.get("branch", task.branchId);
  if (!problem || problem.data.runId !== repository.runId || !branch || branch.data.problemId !== problem.data.id || branch.data.validityStatus !== "current" || task.inputVersion !== problem.data.version) throw new Error("Stale domain problem/branch scope");
  return { stored, problem, branch };
}

/** 只遍历实际所需的证明依赖，不装载无关历史；必要闭包过大时拒绝而不截断。 */
export function validateDomainGraph(repository: Pick<DomainReader, "runId" | "get" | "maxRecords">, roots: [DomainKind, string][]) {
  const visited = new Set<string>(), active = new Set<string>();
  const scoped = (owner: any, kind: DomainKind, id: string) => {
    const target = repository.get(kind, id)?.data;
    if (!target || target.runId !== repository.runId || target.runId !== owner.runId || target.problemId !== owner.problemId || target.branchId !== owner.branchId) throw new Error("Missing or cross-condition proof reference");
    return target;
  };
  const visit = (kind: DomainKind, id: string) => {
    const key = `${kind}/${id}`; if (active.has(key)) throw new Error("Cyclic proof dependency"); if (visited.has(key)) return;
    if (visited.size + active.size >= repository.maxRecords) throw new DomainCapacityError("Necessary proof closure exceeds the configured working set");
    const record = repository.get(kind, id)?.data; if (!record) throw new Error("Missing proof dependency");
    active.add(key);
    const depend = (targetKind: DomainKind, targetId: string) => { scoped(record, targetKind, targetId); visit(targetKind, targetId); };
    if (kind === "task") {
      for (const dependency of record.dependsOn) depend("task", dependency);
      for (const evidence of record.inputEvidenceIds) depend("evidence", evidence);
    } else if (kind === "claim") {
      depend("task", record.authorTaskId);
      const branch = repository.get("branch", record.branchId)?.data;
      if (!branch || digest([...branch.assumptions].sort()) !== digest([...record.conditions].sort())) throw new Error("Claim conditions differ from branch conditions");
      for (const dependency of record.dependsOn) depend("claim", dependency);
      for (const evidence of record.evidenceIds) depend("evidence", evidence);
      for (const reviewId of record.reviewIds) { const review = scoped(record, "review", reviewId); if (review.claimId !== record.id || review.claimVersion !== record.version) throw new Error("Review targets a different claim revision"); }
    } else if (kind === "evidence") {
      const attempt = scoped(record, "attempt", record.attemptId);
      if (attempt.taskId !== record.sourceTaskId || attempt.executionStatus !== "succeeded" || attempt.origin !== "real_tool" || digest(attempt.parameters) !== digest(record.parameters)) throw new Error("Evidence is not bound to an actual successful execution");
      depend("task", record.sourceTaskId);
    }
    active.delete(key); visited.add(key);
  };
  for (const [kind, id] of roots) visit(kind, id);
}
