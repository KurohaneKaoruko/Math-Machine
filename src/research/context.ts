import type { Driver } from "../agents/runner.js";
import { projectContext, type PublicContext } from "../agents/roles.js";
import type { PublicResearchNote, ResearchRoute, AgendaItem } from "../domain/research.js";
import type { Task } from "../domain/schemas.js";
import { domainMetadataId } from "../storage/domain-keys.js";
import { ResearchStore, type RecordKind, type ResearchRecord } from "../storage/research-store.js";
import { digest } from "../storage/store.js";
import { readAuthorization } from "./authorization.js";
import { inPublicScope, publicReference } from "./references.js";
import { requireResearchTask } from "./task-identity.js";
import { publicSourceStatus } from "./public-current.js";

export class ResearchContextCapacityError extends Error {
  readonly reason = "context_capacity";
  constructor(message: string, readonly minimal: boolean, readonly bytes: number, readonly limit: number) { super(message); }
}
export function researchContextByteLimit(configured: number, driver?: Driver) {
  if (!driver) return configured;
  const window = driver.model.contextWindow, output = driver.requestPolicy?.maxOutputTokens ?? 2048;
  if (!Number.isSafeInteger(window) || !Number.isSafeInteger(output) || window < 1 || output < 1) throw new ResearchContextCapacityError("Cannot bound model input capacity", true, 0, 0);
  return Math.max(0, Math.min(configured, Math.floor((window - output - 16384) / 8)));
}
export function contextBytes(context: PublicContext) { return Buffer.byteLength(JSON.stringify(projectContext(context)), "utf8"); }
/** 仅按 ID 展开必要闭包，额外历史按最近来源限额选择；不读取 Solver transcript 或全运行数组。 */
export function buildResearchContext(store: ResearchStore, task: Task, options: { targetClaimId?: string; driver?: Driver; omitOptionalHistory?: boolean } = {}): PublicContext {
  return store.readView(view => {
    const access = { head: view.head(), get: view.get }, current = requireResearchTask(access, task), policy = readAuthorization(access).policy;
    const limit = researchContextByteLimit(policy.context.maxBytes, options.driver), records = new Map<string, ResearchRecord>();
    const scope = { runId: task.runId, problemId: task.problemId, branchId: task.branchId };
    const required = (kind: RecordKind, id: string, root = false): ResearchRecord => {
      const key = `${kind}/${id}`, prior = records.get(key); if (prior) return prior;
      if (records.size >= policy.context.maxRecords) throw new ResearchContextCapacityError("Necessary research dependency closure exceeds record capacity", true, records.size + 1, policy.context.maxRecords);
      const saved = view.get(kind, id);
      if (!saved || !root && !inPublicScope(saved.data, kind as any, scope) || root && saved.data.runId !== task.runId) throw new Error("Missing or cross-scope necessary research context");
      if (["claim", "evidence", "branch"].includes(kind) && saved.data.validityStatus !== "current" || kind === "task" && view.get("scope_status", domainMetadataId("staleTask", id))?.data.value === true) throw new Error("Stale necessary research context");
      records.set(key, saved); return saved;
    };
    const original = required("problem", access.head.rootProblemId, true).data, problem = required("problem", task.problemId).data, branch = required("branch", task.branchId).data;
    const active = new Set<string>(), complete = new Set<string>();
    const visit = (kind: "claim" | "evidence" | "task", id: string, dependency = false) => {
      const key = `${kind}/${id}`; if (active.has(key)) throw new Error("Cyclic necessary research context"); if (complete.has(key)) return;
      const saved = required(kind, id), data = saved.data; active.add(key);
      if (kind === "task") {
        for (const id of data.dependsOn) visit("task", id, true);
        for (const id of data.inputEvidenceIds) visit("evidence", id);
        if (dependency) for (const id of data.outputIds) if (view.get("claim", id)) visit("claim", id);
      } else if (kind === "claim") {
        if (digest([...data.conditions].sort()) !== digest([...branch.assumptions].sort())) throw new Error("Necessary claim assumptions differ from context branch");
        for (const id of data.dependsOn) visit("claim", id);
        for (const id of data.evidenceIds) visit("evidence", id);
        for (const id of data.reviewIds) { const review = required("review", id).data; if (review.claimId !== data.id || review.claimVersion !== data.version) throw new Error("Stale necessary review version"); }
      } else {
        const attempt = view.get("attempt", data.attemptId)?.data;
        if (!attempt || attempt.runId !== task.runId || attempt.problemId !== task.problemId || attempt.branchId !== task.branchId || attempt.origin !== "real_tool" || attempt.executionStatus !== "succeeded" || digest(attempt.parameters) !== digest(data.parameters)) throw new Error("Necessary evidence lacks actual execution binding");
      }
      active.delete(key); complete.add(key);
    };
    visit("task", task.id);
    const continuation = view.get("scope_status", domainMetadataId("contextContinuation", task.id))?.data;
    if (continuation) {
      if (continuation.runId !== task.runId || continuation.problemId !== task.problemId || continuation.branchId !== task.branchId) throw new Error("Cross-scope continuation context");
      for (const id of continuation.claimIds) visit("claim", id);
    }
    const targetClaimId = options.targetClaimId ?? view.get("scope_status", domainMetadataId("taskTargets", task.id))?.data.value;
    if (targetClaimId) visit("claim", targetClaimId);
    const route = required("route", current.binding.routeId).data as ResearchRoute;
    for (const id of route.dependsOn) { if (view.get("claim", id)) visit("claim", id); else if (view.get("evidence", id)) visit("evidence", id); else if (view.get("task", id)) visit("task", id, true); else required("route", id); }
    const context: PublicContext = { problem, branch, task: current.task.data, claims: [], evidence: [], reviews: [], lemmaGoals: {}, research: { originalProblem: original, references: [], dependencyTasks: [], notes: [], agenda: [], route } };
    if (targetClaimId) context.feedback = { claimId: targetClaimId, claimVersion: view.get("claim", targetClaimId)!.data.version };
    if (task.role === "orchestrator") {
      const parent = view.get("scope_status", domainMetadataId("planHead", task.branchId))?.data.value ?? null;
      const sources = store.db.prepare("SELECT id FROM records INDEXED BY attempts_feedback WHERE kind='attempt' AND problem_id=? AND branch_id=? AND (status IN ('failed','timed_out','cancelled') OR json_extract(data,'$.output.stopReason') IN ('length','pending','error','aborted')) ORDER BY sequence DESC,id LIMIT 4").all(task.problemId, task.branchId) as unknown as { id: string }[];
      context.feedback = { parentPlanId: parent, routeId: route.id, expectedRouteRevision: view.get("route", route.id)!.revision, validityGeneration: access.head.validityGeneration, remainingObligations: problem.goal.obligations,
        failureSources: sources.map(row => publicReference(access, "attempt", row.id)),
        ...(view.get("scope_status", `refresh-${current.binding.epochId}`) ? { agendaRefreshOnly: true, instruction: "本周期只诊断并提出结构不同的 nextRoute；不得提交 plan 或重放旧 Solver。没有新路线时提交带来源和具体缺口的 cool；这不证明整个问题不可能解决。" } : {}) };
    }
    for (const record of records.values()) {
      if (record.kind === "claim") { context.claims.push(record.data); const lemma = view.get("lemma_goal", record.id)?.data; if (lemma) context.lemmaGoals![record.id] = lemma; }
      if (record.kind === "evidence") context.evidence.push(record.data);
      if (record.kind === "review") context.reviews.push(record.data);
      if (record.kind === "task" && record.id !== task.id) context.research!.dependencyTasks.push(record.data);
      context.research!.references.push(publicReference(access, record.kind as any, record.id));
    }
    const bytes = contextBytes(context); if (bytes > limit) throw new ResearchContextCapacityError("Minimum necessary research semantics exceed context capacity; conditions and obligations were not truncated", true, bytes, limit);
    if (options.omitOptionalHistory) return context;
    // 可选材料不能挤掉必要语义；每类窗口固定，历史增长不扩大读取量。
    const noteIds = store.db.prepare("SELECT id FROM records WHERE kind='note' AND problem_id=? AND branch_id=? ORDER BY sequence DESC,id LIMIT 12").all(task.problemId, task.branchId) as unknown as { id: string }[];
    const agendas = view.list<AgendaItem>({ kind: "agenda", routeId: route.id, limit: 4 });
    for (const item of agendas) {
      if (records.size >= policy.context.maxRecords) break;
      context.research!.agenda.push(item.data);
      if (contextBytes(context) > limit) context.research!.agenda.pop(); else records.set(`agenda/${item.id}`, item);
    }
    for (const row of noteIds) {
      if (records.size >= policy.context.maxRecords) break;
      const saved = view.get<PublicResearchNote>("note", row.id)!;
      const usable = publicSourceStatus(access, publicReference(access, "note", saved.id), scope, policy.context.maxRecords).current;
      context.research!.notes.push({ note: saved.data, current: usable });
      if (contextBytes(context) > limit) context.research!.notes.pop(); else records.set(`note/${saved.id}`, saved);
    }
    return context;
  });
}
