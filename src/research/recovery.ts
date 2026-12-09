import { parseRecord, type Records } from "../domain/schemas.js";
import { parseResearchRecord } from "../domain/research.js";
import { ResearchStore } from "../storage/research-store.js";
import { RunLock } from "../storage/lock.js";
import { digest } from "../storage/store.js";
import { domainMetadataId } from "../storage/domain-keys.js";
import { domainRead, validateDomainGraph } from "../storage/domain-repository.js";
import { ArtifactStore } from "../storage/artifacts.js";
import { parseConfig } from "../runtime/config.js";
import { runtimeIdentity } from "../runtime/identity.js";
import { activeTime } from "../runtime/clock.js";
import { auditResearchAuthorization, readAuthorization, applyResourceGrant, previewResourceGrant } from "./authorization.js";
import { researchConfigurationDigest, researchToolVersions } from "./configuration.js";
import { resolveExecutionPolicy } from "./policy.js";
import { assertResearchLifecycle } from "./lifecycle.js";
import { researchValidity, processResearchInvalidation } from "./validity.js";
import { describePublicSource } from "./notes.js";
import { publicSourceStatus } from "./public-current.js";
import { SEMANTIC_COVERAGE_ID, type SemanticCoverage } from "./semantics.js";
import { researchBoundary } from "./boundary.js";
import { transitionResearchClock } from "./clock.js";
import { researchProviderHealth } from "./provider-health.js";
import { redactor } from "../storage/redaction.js";

/** 显式恢复允许线性完整审计；普通 inspect 和活动热路径不调用此函数。 */
export function validateResearchRecovery(store: ResearchStore, options: { signal?: AbortSignal; allowTerminal?: boolean; onProgress?: (progress: { commits: number; records: number }) => void } = {}) {
  const head = store.head(), identity = runtimeIdentity();
  if (!options.allowTerminal && ["completed", "cancelled", "cancelling", "failed"].includes(head.lifecycle)) throw new Error("Terminal or unsafe research is read-only; explicit compatible repair or a new run is required");
  if (["harness", "piVersion", "agentRuntime", "schemaVersion"].some(key => (head.identity as any)[key] !== (identity as any)[key])) throw new Error("Incompatible research runtime version; explicit migration or a new run is required");
  assertResearchLifecycle(head); const audit = store.audit(options);
  const saved = store.get("configuration", "configuration");
  if (!saved || saved.revision !== 1 || digest(saved.data.toolVersions) !== digest(researchToolVersions()) || saved.data.strategy !== "collaborative") throw new Error("Research configuration/tool versions are not immutable or compatible");
  const config = parseConfig(saved.data.config);
  if (head.configurationDigest !== researchConfigurationDigest(config)) throw new Error("Research configuration digest mismatch; recovery cannot reset configuration");
  const authorizations = auditResearchAuthorization(store), initial = store.get("authorization", "authorization-0")!.data, policy = store.readView(view => readAuthorization({ head: view.head(), get: view.get }).policy);
  if (digest(initial.policy) !== digest(resolveExecutionPolicy(config, "research"))) throw new Error("Research initial authorization does not match the sealed effective configuration");
  const root = store.get("problem", head.rootProblemId);
  if (!root || root.revision !== 1 || root.data.parentId || root.data.runId !== head.runId) throw new Error("Immutable research root problem mismatch");
  const schemas: Record<string, keyof Records> = { problem: "ProblemRevision", branch: "Branch", task: "Task", plan: "PlanRevision", claim: "ClaimRevision", review: "Review", attempt: "ExecutionAttempt", evidence: "Evidence" };
  let notes = 0, staleNotes = 0;
  for (const row of store.db.prepare("SELECT kind,id FROM records ORDER BY kind,id").iterate() as Iterable<{ kind: any; id: string }>) {
    options.signal?.throwIfAborted(); const record = store.get(row.kind, row.id)!, value = record.data;
    if (schemas[row.kind]) { parseRecord(schemas[row.kind]!, value); if (value.id !== row.id || value.runId !== head.runId) throw new Error("Research domain identity mismatch"); }
    if (["branch", "task", "plan", "claim", "review", "evidence"].includes(row.kind)) {
      if (!store.get("problem", value.problemId) || row.kind !== "branch" && store.get("branch", value.branchId)?.data.problemId !== value.problemId) throw new Error("Research domain problem/branch reference mismatch");
    }
    if (row.kind === "task") {
      const binding = store.get("scope_status", domainMetadataId("researchTask", row.id))?.data, epoch = binding && store.get("epoch", binding.epochId)?.data;
      if (!binding || binding.taskId !== row.id || binding.planRevision !== value.planId || !epoch || epoch.branchId !== value.branchId || epoch.problemId !== value.problemId || !store.get("route", binding.routeId)) throw new Error("Research task/epoch recovery cursor mismatch");
      for (const id of value.dependsOn) if (!store.get("task", id)) throw new Error("Missing research DAG dependency");
    }
    if (["task", "claim", "evidence"].includes(row.kind)) domainRead(store, repo => validateDomainGraph({ ...repo, maxRecords: Number.MAX_SAFE_INTEGER }, [[row.kind, row.id]]));
    if (row.kind === "attempt") {
      if (value.kind === "model" && (value.origin !== policy.provider.mode || policy.provider.mode === "live" && (value.parameters.provider !== policy.provider.provider || value.parameters.model !== policy.provider.model))) throw new Error("Research attempt Provider/model/origin differs from sealed identity");
      const owner = store.get("task", value.taskId)?.data;
      const reservationId = store.get("scope_status", domainMetadataId("attemptReservation", row.id))?.data.reservationId ?? store.get("scope_status", `attempt-${digest(row.id)}`)?.data.reservationId;
      const reservation = reservationId && store.get("reservation", reservationId)?.data;
      if (!owner || owner.problemId !== value.problemId || owner.branchId !== value.branchId || !reservation || reservation.branchId !== value.branchId || !owner.attemptIds.includes(row.id)) throw new Error("Research attempt has no scoped task/reservation");
      if (value.kind !== "model" && value.replay === "never" && ["running", "unknown"].includes(value.executionStatus)) throw new Error("Manual reconciliation required for replay=never research effect");
    }
    if (row.kind === "evidence") {
      const attempt = store.get("attempt", value.attemptId)?.data, artifact = store.get("artifact", `artifact-${value.sha256}`)?.data;
      if (!attempt || attempt.executionStatus !== "succeeded" || attempt.origin !== "real_tool" || attempt.taskId !== value.sourceTaskId || digest(attempt.parameters) !== digest(value.parameters) || !artifact || artifact.path !== value.artifactPath || digest(new ArtifactStore(store.directory).verify(artifact).result) !== digest(value.result)) throw new Error("Research evidence/artifact binding mismatch");
    }
    if (row.kind === "epoch") {
      parseResearchRecord("ResearchEpoch", value);
      if (value.number > head.epochNumber || value.runId !== head.runId || store.get("route", value.routeId)?.data.branchId !== value.branchId || value.number === head.epochNumber && value.id !== head.currentEpochId || value.number < head.epochNumber && !["completed", "interrupted"].includes(value.phase)) throw new Error("Research epoch cursor/sequence mismatch");
    }
    if (row.kind === "note") {
      parseResearchRecord("PublicResearchNote", value); notes++;
      const sources = value.sourceRefs.map((ref: any) => { const source = store.readView(view => view.version(ref.kind, ref.id, ref.version)); if (!source || source.sha256 !== ref.sha256 || ref.validityGeneration > head.validityGeneration) throw new Error("Research note historical source mismatch"); return source; });
      const prefix = value.category === "summary" ? "确定性周期摘要（索引，不是证明）" : "公开研究笔记（来源索引，不提升结论等级）";
      if (value.summary !== `${prefix}\n${sources.map(describePublicSource).join("\n")}`) throw new Error("Research note is not its source-linked public projection");
      const current = store.readView(view => publicSourceStatus({ head: view.head(), get: view.get }, { kind: "note", id: row.id, version: record.revision, sha256: record.sha256, validityGeneration: head.validityGeneration }, value)); if (!current.current) staleNotes++;
    }
  }
  const count = (store.db.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='epoch'").get() as { count: number }).count;
  if (count !== head.epochNumber || head.currentEpochId && !store.get("epoch", head.currentEpochId)) throw new Error("Missing or duplicated research epoch sequence");
  let number = 0;
  for (const row of store.db.prepare("SELECT id FROM records WHERE kind='epoch' ORDER BY json_extract(data,'$.number')").iterate() as Iterable<{ id: string }>) {
    const epoch = store.get("epoch", row.id)!.data;
    if (epoch.number !== ++number || row.id !== `epoch-${digest({ runId: head.runId, number })}`) throw new Error("Research epoch deterministic identity/ordinal mismatch");
  }
  const coverage = store.get<SemanticCoverage>("scope_status", SEMANTIC_COVERAGE_ID)?.data;
  if (coverage && (coverage.rootDigest !== root.sha256 || coverage.configurationDigest !== head.configurationDigest || coverage.leaves.some(leaf => digest(store.get("problem", leaf.problemId)?.data) !== leaf.problemDigest || store.get("branch", leaf.branchId)?.data.problemId !== leaf.problemId))) throw new Error("Research semantic coverage recovery mismatch");
  const validity = store.readView(view => researchValidity({ head: view.head(), get: view.get })), pending = (store.db.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='scope_status' AND status='invalidation_job_pending'").get() as { count: number }).count;
  if (pending !== validity.pendingJobs) throw new Error("Research pending validity jobs mismatch");
  for (const row of store.db.prepare("SELECT id FROM records WHERE kind='scope_status' AND status='invalidation_job_pending'").iterate() as Iterable<{ id: string }>) {
    const job = store.get("scope_status", row.id)!.data, items = (store.db.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='scope_status' AND status=?").get(`invalidation_item:${row.id}`) as { count: number }).count;
    if (items !== job.pendingItems || job.generation > head.validityGeneration || !store.get(job.rootKind, job.rootId)) throw new Error("Research invalidation recovery cursor mismatch");
  }
  return { head, audit, authorizations, notes, staleNotes, config, policy };
}
/** 调用方必须持有独占锁并完成校验；分批对账不清零实际/未知消耗。 */
export async function reconcileResearchRecovery(store: ResearchStore, options: { signal?: AbortSignal; now?: () => number } = {}) {
  for (;;) {
    await researchBoundary(options.signal);
    const rows = store.db.prepare("SELECT id FROM records WHERE kind='attempt' AND status='running' ORDER BY id LIMIT 32").all() as unknown as { id: string }[]; if (!rows.length) break;
    store.transact("research_interrupted_attempts_reconciled", { attemptIds: rows.map(row => row.id) }, tx => {
      for (const row of rows) {
        const attempt = tx.get("attempt", row.id)!, key = tx.get("scope_status", domainMetadataId("attemptReservation", row.id)) ?? tx.get("scope_status", `attempt-${digest(row.id)}`);
        if (!key) throw new Error("Missing interrupted research reservation");
        if (tx.get("reservation", key.data.reservationId)?.data.status === "reserved") tx.settle(key.data.reservationId, null, "interrupted_unknown_result");
        tx.put("attempt", row.id, { ...attempt.data, executionStatus: "unknown", usageKnown: false, costUsd: attempt.data.origin === "mock" ? 0 : null }, attempt.revision);
      }
    });
  }
  while (store.readView(view => researchValidity({ head: view.head(), get: view.get }).pendingJobs)) { await researchBoundary(options.signal); processResearchInvalidation(store); }
  for (;;) {
    await researchBoundary(options.signal);
    const rows = store.db.prepare("SELECT id FROM records WHERE kind='scope_status' AND status='running' AND json_type(data,'$.sessionId')='text' LIMIT 32").all() as unknown as { id: string }[]; if (!rows.length) break;
    store.transact("research_interrupted_sessions_reconciled", {}, tx => { for (const row of rows) { const record = tx.get("scope_status", row.id)!; tx.put("scope_status", row.id, { ...record.data, status: "unknown", reason: "interrupted_private_session_not_restored" }, record.revision); } });
  }
  const head = store.head(), epoch = head.currentEpochId ? store.get("epoch", head.currentEpochId)?.data : null;
  if (epoch && !["completed", "interrupted"].includes(epoch.phase)) {
    let after = "";
    for (;;) {
      await researchBoundary(options.signal);
      const rows = store.db.prepare("SELECT id FROM relations WHERE from_kind='epoch' AND from_id=? AND relation='owns_task' AND id>? ORDER BY id LIMIT 32").all(epoch.id, after) as unknown as { id: string }[]; if (!rows.length) break;
      store.transact("research_interrupted_tasks_requeued", { epochId: epoch.id, after }, tx => {
        for (const row of rows) {
          const edge = tx.get("relation", row.id)!.data, task = tx.get("task", edge.toId)!;
          if (["running", "cancelled"].includes(task.data.executionStatus)) {
            tx.put("task", task.id, { ...task.data, executionStatus: task.data.outputIds.length ? "succeeded" : "failed" }, task.revision);
            if (!task.data.outputIds.length) tx.put("scope_status", domainMetadataId("providerTaskRetry", task.id), { runId: tx.head.runId, taskId: task.id, epochId: epoch.id, retry: true, reason: "interrupted_recovery" });
          }
        }
      }); after = rows.at(-1)!.id;
    }
  }
  store.transact("research_recovery_reconciled", {}, tx => {
    const now = options.now?.() ?? Date.now(); tx.head.clock = { activeMs: activeTime(tx.head.clock, now), runningSince: null };
    if (epoch && !["completed", "interrupted"].includes(epoch.phase)) {
      const key = `clock-${digest(epoch.id)}`, clock = tx.get("scope_status", key); if (clock) tx.put("scope_status", key, { ...clock.data, clock: { activeMs: activeTime(clock.data.clock, now), runningSince: null } }, clock.revision);
    }
  });
}
export function activateRecoveredResearch(store: ResearchStore, now = Date.now()) {
  const head = store.head();
  if (["completed", "cancelled", "cancelling", "failed"].includes(head.lifecycle)) throw new Error("Terminal or unsafe research cannot be reactivated");
  if (head.lifecycle === "waiting_retry") return head;
  if (["awaiting_input", "awaiting_capability"].includes(head.lifecycle)) return head;
  const suspended = store.get("scope_status", "suspension-authorization")?.data;
  if (head.lifecycle === "awaiting_resource" && (!suspended || head.authorizationVersion <= suspended.authorizationVersion)) return head;
  return store.transact("research_explicitly_resumed", { authorizationVersion: head.authorizationVersion }, tx => {
    const provider = researchProviderHealth(store);
    if (provider?.status === "cooling") { tx.head.lifecycle = "waiting_retry"; tx.head.suspensionReason = "provider_cooldown"; tx.head.nextWakeAt = new Date(provider.nextWakeAt!).toISOString(); }
    else if (provider?.status === "blocked") { tx.head.lifecycle = "awaiting_input"; tx.head.suspensionReason = `provider_${provider.failureClass}`; tx.head.nextWakeAt = null; }
    else {
      tx.head.lifecycle = "running"; tx.head.suspensionReason = null; tx.head.nextWakeAt = null;
      const epoch = tx.head.currentEpochId ? tx.get("epoch", tx.head.currentEpochId)?.data : null;
      if (epoch && !["completed", "interrupted"].includes(epoch.phase)) transitionResearchClock(tx, true, tx.head.currentEpochId, now);
    }
    tx.head.terminationReason = null; assertResearchLifecycle(tx.head);
  }, { expectedStateVersion: head.stateVersion }).head;
}
/** 先在只读连接完整检查，取得独占锁后再检查一次；任何拒绝均不改研究提交。 */
export async function withRecoveredResearch<T>(directory: string, operation: (store: ResearchStore, recovery: ReturnType<typeof validateResearchRecovery>) => Promise<T>, options: { signal?: AbortSignal; now?: () => number; resourceGrant?: unknown } = {}) {
  const lock = new RunLock(directory); let writer: ResearchStore | undefined;
  try {
    const inspect = new ResearchStore(directory, { readOnly: true }); let recovery: ReturnType<typeof validateResearchRecovery>, storage;
    try { recovery = validateResearchRecovery(inspect, options); storage = options.resourceGrant === undefined ? recovery.policy.storage : previewResourceGrant(inspect, options.resourceGrant).storage; } finally { inspect.close(); }
    const names = [...(recovery.config.redactEnvNames ?? []), ...(recovery.config.provider.mode === "live" ? [recovery.config.provider.apiKeyEnv] : [])];
    options.signal?.throwIfAborted(); writer = new ResearchStore(directory, { storage, sanitize: redactor(names.map(name => process.env[name] ?? ""), process.env, { truncatePublicText: false, preserveStructuralPaths: true }) });
    validateResearchRecovery(writer, options); if (options.resourceGrant !== undefined) applyResourceGrant(writer, options.resourceGrant); await reconcileResearchRecovery(writer, options);
    return await operation(writer, recovery);
  } finally { writer?.close(); lock.release(); }
}
