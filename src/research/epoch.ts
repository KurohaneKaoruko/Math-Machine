import { RoleExecutionError } from "../agents/runner.js";
import type { ResearchEpoch, PublicReference } from "../domain/research.js";
import type { Task, Role } from "../domain/schemas.js";
import { ResearchStore } from "../storage/research-store.js";
import { domainMetadataId } from "../storage/domain-keys.js";
import { digest } from "../storage/store.js";
import { settleConcurrent } from "../runtime/concurrency.js";
import { submitCandidate, submitReview } from "../verification/claims.js";
import { checkClaim } from "../verification/gate.js";
import { readAuthorization } from "./authorization.js";
import { reserveResearch, settleResearch, ResearchBudgetError } from "./budget.js";
import { ResearchTimeLimitError } from "./clock.js";
import { createResearchContinuation, effectiveResearchTask } from "./continuation.js";
import { executeResearchTask, type ResearchTaskOptions } from "./execution.js";
import { ResearchPlanSubmissionSchema, submitResearchPlan } from "./planner.js";
import { recordResearchProgress } from "./progress.js";
import { recordEpochSummary } from "./notes.js";
import { publicReference } from "./references.js";
import { coolResearchRoute, coolStagnantResearchRoute, refreshResearchAgenda } from "./route-cooling.js";
import { bindResearchTask, makeResearchTask } from "./task-identity.js";
import { processResearchInvalidation, researchValidity, ResearchValidityError } from "./validity.js";
import { runResearchController, type ResearchControllerOptions } from "./controller.js";
import { prepareResearchSemantics } from "./semantics.js";
import { evaluateResearchCompletion, commitResearchCompletion } from "./completion.js";
import { classifyResearchIdle, resolveResearchIdle, seedResearchAgenda, suspendResearch, waitForResearchWake, type ResearchIdleOptions } from "./idle.js";
import { recordResearchFailure } from "./failure.js";
import { finishResearchControl } from "./lifecycle.js";
import { enterResearchProviderWait, researchProviderHealth, ResearchProviderCooldownError, wakeResearchProvider } from "./provider-health.js";
import { attachControl, combinedSignal, controlFor, detachControl, RunControl } from "../runtime/control.js";
import { watchControlChannel } from "../runtime/control-channel.js";
import { researchBoundary } from "./boundary.js";
import { observeResearch, type ResearchProgressEvent } from "./observation.js";

const doneKey = (epochId: string, round: number) => domainMetadataId("epochRound", digest({ epochId, round }));
const isLocalStop = (error: unknown) => (error instanceof ResearchBudgetError || error instanceof ResearchTimeLimitError) && error.local;
function outputFailure(error: unknown) {
  return error instanceof RoleExecutionError && ["length", "pending", "toolUse", "missing_response", "turn_limit", "invalid_output"].includes(error.reason) || error instanceof Error && error.message === "Agent ended without a validated domain submission";
}
function permissions(store: ResearchStore, role: Role) { return store.get("configuration", "configuration")?.data.config?.permissions?.[role] ?? ["math_calculate", "research_read"]; }
async function drainInvalidation(store: ResearchStore, signal?: AbortSignal) {
  while (store.readView(view => researchValidity({ head: view.head(), get: view.get }).pendingJobs)) { await researchBoundary(signal); processResearchInvalidation(store); }
}
function gateScope(store: ResearchStore, task: Task, epochId: string, signal?: AbortSignal) {
  const branch = store.get("branch", task.branchId)!.data;
  return { runId: task.runId, problemId: task.problemId, branchId: task.branchId, taskId: task.id, epochId, assumptions: branch.assumptions, allowedTools: task.allowedTools, seed: store.get("configuration", "configuration")?.data.config?.seed ?? 1, signal };
}
function schedulePlanner(store: ResearchStore, epoch: ResearchEpoch, round: number) {
  const problem = store.get("problem", epoch.problemId)!.data, branch = store.get("branch", epoch.branchId)!.data;
  const identity = { epochId: epoch.id, routeId: epoch.routeId, planRevision: `planning-${digest({ epochId: epoch.id, round })}`, nodeKey: "planner" };
  const task = makeResearchTask(epoch.runId, problem, "orchestrator", branch, identity, [], permissions(store, "orchestrator"));
  const key = domainMetadataId("planningReservation", task.id);
  if (!store.get("task", task.id)) reserveResearch(store, { branchId: epoch.branchId, epochId: epoch.id, kind: "planning_round", demand: { planningRounds: 1 } }, (tx, reservationId) => {
    tx.put("task", task.id, task, 0); bindResearchTask(tx, task, identity); tx.put("scope_status", key, { runId: epoch.runId, taskId: task.id, reservationId }, 0);
    tx.put("scope_status", domainMetadataId("epochExecutionState", epoch.id), { runId: epoch.runId, epochId: epoch.id, round, lastPlannerId: task.id });
  }, `planner:${digest(task.id)}`);
  const reservation = store.get("scope_status", key)?.data.reservationId;
  if (!reservation) throw new Error("Missing research planning reservation");
  if (store.get("reservation", reservation)!.data.status === "reserved") settleResearch(store, reservation, { planningRounds: 1 }, "scheduled_research_planning_round");
  return task;
}
async function executePublicTask(store: ResearchStore, task: Task, options: ResearchTaskOptions) {
  let current = effectiveResearchTask(store, task);
  if (store.get("scope_status", domainMetadataId("providerTaskRetry", current.id)) && current.executionStatus === "failed") {
    if (current.outputIds.length) {
      store.transact("research_committed_submission_reused", { taskId: current.id }, tx => { const record = tx.get("task", current.id)!; tx.put("task", record.id, { ...record.data, executionStatus: "succeeded" }, record.revision); }); return;
    }
    current = createResearchContinuation(store, current, { reason: "provider_retry" });
  }
  if (["succeeded", "failed", "cancelled", "blocked"].includes(current.executionStatus)) return;
  try {
    await executeResearchTask(store, current, options, async (payload, actualTask) => {
      if (actualTask.role === "orchestrator") return submitResearchPlan(store, actualTask, payload);
      if (actualTask.role === "solver") return submitCandidate(store, actualTask, payload);
      const result = submitReview(store, actualTask, payload);
      if (payload.counterexamples?.length || payload.counterexampleEvidenceIds?.length) await checkClaim(store, payload.claimId, gateScope(store, actualTask, store.head().currentEpochId!, options.signal), { counterexampleOnly: true });
      return result;
    });
  } catch (error) {
    if (!outputFailure(error)) throw error;
    store.transact("research_role_output_feedback", { taskId: current.id, reason: String(error) }, () => {});
  }
}
async function executePlan(store: ResearchStore, epoch: ResearchEpoch, planId: string, options: ResearchTaskOptions) {
  const plan = store.get("plan", planId)!.data;
  for (;;) {
    options.signal?.throwIfAborted();
    const tasks = plan.taskIds.map((id: string) => effectiveResearchTask(store, store.get<Task>("task", id)!.data)) as Task[];
    const pending = tasks.filter(task => ["pending", "running"].includes(task.executionStatus) || task.executionStatus === "failed" && store.get("scope_status", domainMetadataId("providerTaskRetry", task.id))); if (!pending.length) return;
    const ready = pending.filter(task => task.dependsOn.every(id => {
      const dependency = store.get<Task>("task", id)?.data;
      return !!dependency && effectiveResearchTask(store, dependency).executionStatus === "succeeded";
    }));
    if (!ready.length) {
      store.transact("research_dag_dependencies_blocked", { planId }, tx => { for (const task of pending) { const current = tx.get("task", task.id)!; tx.put("task", task.id, { ...current.data, executionStatus: "blocked" }, current.revision); } }); return;
    }
    await settleConcurrent(ready.map(task => executePublicTask(store, task, options)));
    await reviewEpochCandidates(store, epoch, options);
    if (evaluateResearchCompletion(store).complete) return;
  }
}
function epochRelations(store: ResearchStore, epochId: string, relation: string, after = "", limit = 32) {
  const ids = store.db.prepare("SELECT id FROM relations WHERE from_kind='epoch' AND from_id=? AND relation=? AND id>? ORDER BY id LIMIT ?").all(epochId, relation, after, limit) as unknown as { id: string }[];
  return ids.map(row => { const edge = store.get("relation", row.id)!; if (edge.data.fromKind !== "epoch" || edge.data.fromId !== epochId || edge.data.relation !== relation) throw new Error("Research epoch output index integrity mismatch"); return edge; });
}
async function reviewEpochCandidates(store: ResearchStore, epoch: ResearchEpoch, options: ResearchTaskOptions) {
  let cursor = "";
  for (;;) {
    const page = epochRelations(store, epoch.id, "produced_claim", cursor); if (!page.length) return;
    for (const edge of page) {
      options.signal?.throwIfAborted(); const claimId = edge.data.toId, receiptKey = domainMetadataId("epochClaimChecked", digest({ epochId: epoch.id, claimId }));
      if (store.get("scope_status", receiptKey)) continue;
      const claim = store.get("claim", claimId)?.data; if (!claim || claim.validityStatus !== "current") continue;
      const author = store.get<Task>("task", claim.authorTaskId)!.data, problem = store.get("problem", claim.problemId)!.data, branch = store.get("branch", claim.branchId)!.data;
      const reviewers = (["skeptic", "verifier"] as const).map(role => {
        const identity = { epochId: epoch.id, routeId: epoch.routeId, planRevision: author.planId!, nodeKey: `review-${digest({ claimId, role })}` };
        const task = makeResearchTask(epoch.runId, problem, role, branch, identity, [author.id], permissions(store, role));
        if (!store.get("task", task.id)) store.transact("research_review_scheduled", { claimId, role }, tx => { tx.put("task", task.id, task, 0); bindResearchTask(tx, task, identity); tx.put("scope_status", domainMetadataId("taskTargets", task.id), { runId: epoch.runId, name: "taskTargets", key: task.id, value: claimId }, 0); });
        return task;
      });
      await settleConcurrent(reviewers.map(task => executePublicTask(store, task, options)));
      if (store.get("claim", claimId)!.data.validityStatus === "current") await checkClaim(store, claimId, gateScope(store, effectiveResearchTask(store, reviewers[1]!), epoch.id, options.signal));
      await drainInvalidation(store, options.signal);
      store.transact("research_epoch_claim_checked", { epochId: epoch.id, claimId }, tx => tx.put("scope_status", receiptKey, { runId: epoch.runId, epochId: epoch.id, claimId }, 0));
    }
    cursor = page.at(-1)!.id;
  }
}
async function checkpointProgress(store: ResearchStore, epoch: ResearchEpoch, signal?: AbortSignal) {
  const key = domainMetadataId("epochProgressCursor", epoch.id), stages = ["produced_evidence", "produced_claim", "produced_refutation"];
  for (;;) {
    await researchBoundary(signal);
    const state = store.get("scope_status", key)?.data ?? { stage: 0, after: "" };
    if (state.stage >= stages.length) break;
    const relation = stages[state.stage]!, page = epochRelations(store, epoch.id, relation, state.after);
    if (page.length) recordResearchProgress(store, { epochId: epoch.id, routeId: epoch.routeId, evidenceIds: relation === "produced_evidence" ? page.map(edge => edge.data.toId) : [], claimIds: relation === "produced_claim" ? page.map(edge => edge.data.toId) : [], refutationIds: relation === "produced_refutation" ? page.map(edge => edge.data.toId) : [], batchKey: digest({ stage: state.stage, after: state.after }), final: false });
    store.transact("research_epoch_progress_cursor", { epochId: epoch.id, stage: state.stage, after: state.after }, tx => tx.put("scope_status", key, { runId: epoch.runId, epochId: epoch.id, stage: page.length ? state.stage : state.stage + 1, after: page.at(-1)?.id ?? "" }));
  }
  recordResearchProgress(store, { epochId: epoch.id, routeId: epoch.routeId, evidenceIds: [], claimIds: [], refutationIds: [], batchKey: "final", final: true });
}
async function closePendingTasks(store: ResearchStore, epoch: ResearchEpoch, signal?: AbortSignal) {
  let cursor = "";
  for (;;) {
    await researchBoundary(signal);
    const page = epochRelations(store, epoch.id, "owns_task", cursor); if (!page.length) return;
    store.transact("research_epoch_pending_tasks_closed", { epochId: epoch.id, after: cursor }, tx => {
      for (const edge of page) { const task = tx.get<Task>("task", edge.data.toId)!; if (["pending", "running"].includes(task.data.executionStatus)) tx.put("task", task.id, { ...task.data, executionStatus: "cancelled" }, task.revision); }
    });
    cursor = page.at(-1)!.id;
  }
}
/** 单周期有界执行器；主控制器只管理周期，不实现任何模型／工具续跑。 */
export async function executeResearchEpoch(store: ResearchStore, epoch: ResearchEpoch, options: ResearchTaskOptions & { now?: () => number }) {
  const finishKey = domainMetadataId("epochExecutionFinished", epoch.id); if (store.get("scope_status", finishKey)) return;
  const policy = store.readView(view => readAuthorization({ head: view.head(), get: view.get }).policy);
  const refreshOnly = !!store.get("scope_status", `refresh-${epoch.id}`); let refreshCreatedRoute = false;
  try {
    for (let round = 1; round <= (refreshOnly ? 1 : policy.epoch.planningRounds); round++) {
      options.signal?.throwIfAborted(); if (store.get("scope_status", doneKey(epoch.id, round))) continue;
      if (evaluateResearchCompletion(store).complete) break;
      const planner = schedulePlanner(store, epoch, round);
      await executePublicTask(store, planner, { ...options, planSchema: ResearchPlanSubmissionSchema });
      const actualPlanner = effectiveResearchTask(store, planner), diagnosis = store.get("scope_status", domainMetadataId("routeDiagnosis", actualPlanner.id))?.data;
      if (refreshOnly) { refreshCreatedRoute = !!diagnosis?.nextRouteId; break; }
      if (diagnosis?.action === "cool") {
        const route = store.get("route", epoch.routeId)!; coolResearchRoute(store, route.id, route.revision, "stagnation", diagnosis.summary, diagnosis.sourceRefs); break;
      }
      const planId = actualPlanner.outputIds.find(id => store.get("plan", id));
      if (planId) {
        store.transact("research_epoch_plan_selected", { epochId: epoch.id, planId }, tx => { const current = tx.get("epoch", epoch.id)!; tx.put("epoch", epoch.id, { ...current.data, phase: "executing", planId }, current.revision); });
        await executePlan(store, epoch, planId, options); await reviewEpochCandidates(store, epoch, options);
      }
      store.transact("research_epoch_round_completed", { epochId: epoch.id, round }, tx => tx.put("scope_status", doneKey(epoch.id, round), { runId: epoch.runId, epochId: epoch.id, round, plannerTaskId: planner.id, planId: planId ?? null }, 0));
    }
  } catch (error) {
    if (error instanceof ResearchValidityError) await drainInvalidation(store, options.signal);
    else if (!isLocalStop(error)) throw error;
    store.transact("research_epoch_local_boundary", { epochId: epoch.id, reason: String(error) }, () => {});
  }
  options.signal?.throwIfAborted(); await drainInvalidation(store, options.signal); await closePendingTasks(store, epoch, options.signal); await checkpointProgress(store, epoch, options.signal);
  coolStagnantResearchRoute(store, epoch.routeId);
  if (refreshOnly) refreshResearchAgenda(store, !refreshCreatedRoute, options.now?.() ?? Date.now(), `refresh-epoch:${epoch.id}`);
  const plannerId = store.get("scope_status", domainMetadataId("epochExecutionState", epoch.id))?.data.lastPlannerId;
  const lastPlanner = plannerId ? store.get<Task>("task", plannerId)?.data : null;
  if (lastPlanner) {
    const sources: { kind: PublicReference["kind"]; id: string }[] = [{ kind: "task", id: lastPlanner.id }];
    for (const edge of epochRelations(store, epoch.id, "produced_claim", "", 12)) sources.push({ kind: "claim", id: edge.data.toId });
    for (const edge of epochRelations(store, epoch.id, "produced_evidence", "", 12)) sources.push({ kind: "evidence", id: edge.data.toId });
    recordEpochSummary(store, { epochId: epoch.id, routeId: epoch.routeId, authorTaskId: lastPlanner.id, sources });
  }
  store.transact("research_epoch_execution_finished", { epochId: epoch.id }, tx => tx.put("scope_status", finishKey, { runId: epoch.runId, epochId: epoch.id }, 0));
}
type ResearchEngineOptions = ResearchTaskOptions & Omit<ResearchControllerOptions, "executeEpoch" | "resolveIdle"> & ResearchIdleOptions & { control?: RunControl; onProgress?: (event: Readonly<ResearchProgressEvent>) => void };
export async function runResearchEngine(store: ResearchStore, options: ResearchEngineOptions) {
  const existing = controlFor(store), control = existing ?? options.control ?? new RunControl(), owned = !existing;
  if (owned) attachControl(store, control);
  const stopControl = owned ? watchControlChannel(store, control) : undefined;
  const observation = observeResearch(store, options.onProgress);
  try { return await runControlledResearchEngine(store, { ...options, signal: combinedSignal(options.signal, control.signal) }); }
  finally { observation.stop(); stopControl?.(); if (owned) detachControl(store, control); observation.emit(); }
}
async function runControlledResearchEngine(store: ResearchStore, options: ResearchEngineOptions) {
  for (;;) {
    try { return await runResearchEngineLoop(store, options); }
    catch (error) {
      if (error instanceof ResearchProviderCooldownError && !options.signal?.aborted && ["created", "running"].includes(store.head().lifecycle)) { enterResearchProviderWait(store, options.now?.() ?? Date.now()); continue; }
      recordResearchFailure(store, error, options.signal, options.now?.() ?? Date.now()); return { reason: "inactive" as const, head: store.head() };
    }
  }
}
async function runResearchEngineLoop(store: ResearchStore, options: ResearchTaskOptions & Omit<ResearchControllerOptions, "executeEpoch" | "resolveIdle"> & ResearchIdleOptions) {
  if (["pausing", "cancelling"].includes(store.head().lifecycle)) finishResearchControl(store, options.now?.() ?? Date.now());
  if (store.head().lifecycle === "waiting_retry") await waitForResearchWake(store, options);
  if (!["created", "running"].includes(store.head().lifecycle)) return { reason: "inactive" as const, head: store.head() };
  if (researchProviderHealth(store)?.status === "cooling") { const health = researchProviderHealth(store)!; if ((options.now?.() ?? Date.now()) < health.nextWakeAt!) throw new ResearchProviderCooldownError(health); wakeResearchProvider(store, options.now?.() ?? Date.now()); }
  prepareResearchSemantics(store); commitResearchCompletion(store, options.now?.() ?? Date.now());
  if (store.head().lifecycle !== "completed") {
    const coverage = prepareResearchSemantics(store); if (coverage.questions.length || coverage.uncovered) { const blocker = classifyResearchIdle(store)!; suspendResearch(store, blocker, options.now?.() ?? Date.now()); return { reason: "inactive" as const, head: store.head() }; }
    seedResearchAgenda(store);
  }
  const result = await runResearchController(store, { ...options, resolveIdle: () => resolveResearchIdle(store, options), executeEpoch: epoch => executeResearchEpoch(store, epoch, options), afterEpoch: async epoch => { commitResearchCompletion(store, options.now?.() ?? Date.now()); await options.afterEpoch?.(epoch); } });
  if (["pausing", "cancelling"].includes(store.head().lifecycle)) finishResearchControl(store, options.now?.() ?? Date.now());
  return { ...result, head: store.head() };
}
