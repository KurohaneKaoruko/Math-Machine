import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { parseRecord, type ProblemRevision, type Role, type Task } from "../domain/schemas.js";
import { runRoleTask, projectContext, type PlanSubmission } from "../agents/roles.js";
import { PiRoleSession, type Driver } from "../agents/runner.js";
import { runtimeIdentity } from "../runtime/identity.js";
import { RunStore, digest, cleanJson, type StoredEvent } from "../storage/store.js";
import { RunLock } from "../storage/lock.js";
import { exportRun } from "../storage/exports.js";
import { mathRegistry, type ToolScope } from "../tools/registry.js";
import { submitCandidate, submitReview } from "../verification/claims.js";
import { checkClaim } from "../verification/gate.js";
import { createProblem } from "../domain/problems.js";
import { branchInterpretations } from "./interpretations.js";
import { branchParameters } from "./parameters.js";
import { makeTask } from "./tasks.js";
import { submitPlan, taskReady } from "./plans.js";
import { concurrencyFor, settleConcurrent } from "../runtime/concurrency.js";
import { recordProgress } from "./progress.js";
import { reserve, settle, defaultBudget, validateBudget, type BudgetConfig, BudgetError } from "../runtime/budget.js";
import { governedDriver } from "../runtime/governed-driver.js";
import { clockTransition, timeSignal, checkTime } from "../runtime/clock.js";
import { RunControl, attachControl, controlFor, combinedSignal } from "../runtime/control.js";
import { watchControlChannel } from "../runtime/control-channel.js";
import { configuration } from "../runtime/recovery.js";
import { WORKER_VERSION } from "../tools/worker.js";
import { requireTaskScope } from "../verification/graph.js";
import { redactor } from "../storage/redaction.js";
import { configurationForOptions, type HarnessConfig } from "../runtime/config.js";
export { makeTask } from "./tasks.js";

export type ProblemInput = Omit<ProblemRevision, "schemaVersion" | "id" | "runId" | "version" | "parentId" | "source" | "mode">;
export type DriverFactory = (task: Task, context: ReturnType<typeof projectContext>) => Driver;
export interface SolveOptions { directory: string; problem: ProblemInput; driverFactory: DriverFactory; seed?: number; signal?: AbortSignal; unattended?: boolean; maxBranches?: number; domainChoices?: Parameters<typeof branchInterpretations>[3]; concurrency?: { roles: number; models: number; workers?: number }; maxPlanningRounds?: number; stagnationLimit?: number; budget?: BudgetConfig; activeTimeLimitMs?: number; deadline?: string; retry?: { maxAttempts: number; baseDelayMs: number }; control?: RunControl; onEvent?: (event: StoredEvent) => void; config?: unknown; redactEnvNames?: string[]; permissions?: Partial<Record<Role, string[]>>; runId?: string; strategy?: "multi" | "single"; execution?: HarnessConfig["execution"] }
const singleSessions = new WeakMap<RunStore, PiRoleSession>();

export function contextFor(store: RunStore, task: Task, feedback?: unknown) {
  const s = store.snapshot();
  return { problem: s.problems.find((p: any) => p.id === task.problemId), branch: s.branches.find((b: any) => b.id === task.branchId), task, claims: s.claims, evidence: s.evidence, reviews: s.reviews, lemmaGoals: s.lemmaGoals ?? {}, feedback: s.recovering ? { ...(feedback as object ?? {}), recovery: { newAgent: true, taskId: task.id, interruptedAttemptIds: s.attempts.filter((a: any) => a.taskId === task.id && ["unknown", "cancelled"].includes(a.executionStatus)).map((a: any) => a.id), instruction: "从原问题与当前公开证据重新开始；中断会话不可恢复。" } } : feedback, capabilities: mathRegistry(store).available() };
}
export function scopeFor(store: RunStore, task: Task): ToolScope {
  const s = store.snapshot();
  return { runId: s.runId, problemId: task.problemId, branchId: task.branchId, taskId: task.id, assumptions: s.branches.find((b: any) => b.id === task.branchId).assumptions, seed: s.seed, allowedTools: task.allowedTools };
}

export async function executeTask(store: RunStore, task: Task, options: Pick<SolveOptions, "driverFactory" | "signal">, submit: (payload: any) => unknown, feedback?: unknown) {
  checkTime(store.snapshot());
  options = { ...options, signal: combinedSignal(options.signal, controlFor(store)?.task(task.branchId, task.id)) };
  options.signal?.throwIfAborted();
  const saved = store.snapshot().tasks.find((t: Task) => t.id === task.id);
  if (saved?.executionStatus === "succeeded") { store.update("completed_task_reused", { taskId: task.id }, () => {}); return; }
  return concurrencyFor(store).roles.use(() => executeTaskNow(store, task, options, submit, feedback), options.signal);
}
async function executeTaskNow(store: RunStore, task: Task, options: Pick<SolveOptions, "driverFactory" | "signal">, submit: (payload: any) => unknown, feedback?: unknown) {
  const context = contextFor(store, task, feedback), driver = options.driverFactory(task, projectContext(context));
  const state = store.snapshot(), prior = state.roleSessions.find((s: any) => s.role === task.role);
  if (state.recovering && prior && (prior.origin !== driver.origin || driver.origin === "live" && (prior.provider !== driver.model.provider || prior.model !== driver.model.id))) throw new Error("Recovery cannot silently change role Provider/model/origin");
  const sessionId = `session-${randomUUID()}`;
  store.update("role_started", { taskId: task.id, sessionId, role: task.role, origin: driver.origin }, s => {
    s.tasks.find((t: any) => t.id === task.id).executionStatus = "running";
    s.roleSessions.push({ id: sessionId, taskId: task.id, role: task.role, origin: driver.origin, provider: driver.model.provider, model: driver.model.id, inputDigest: digest(projectContext(context)) });
  });
  try {
    const single = state.strategy === "single";
    if (single && task.role !== "solver") throw new Error("Single Agent baseline cannot invoke another role");
    if (single && !singleSessions.has(store)) singleSessions.set(store, new PiRoleSession());
    const result = await runRoleTask({ context, driver: governedDriver(store, task, driver), signal: options.signal, session: single ? singleSessions.get(store) : undefined,
      beforeRequest: () => {
        const current = store.snapshot(); requireTaskScope(current, task);
        if (!current.branches.some((b: any) => b.id === task.branchId && b.validityStatus === "current" && b.problemId === task.problemId) || task.inputEvidenceIds.some(id => !current.evidence.some((e: any) => e.id === id && e.validityStatus === "current"))) throw new Error("Request input version/evidence is stale");
      },
      tools: mathRegistry(store).nativeTools({ ...scopeFor(store, task), signal: options.signal }),
      submit: async payload => {
        try { return await submit(payload); }
        catch (error) { store.update("role_submission_rejected", { taskId: task.id, error: String(error) }, () => {}); throw error; }
      },
      onEvent: event => {
        if (["agent_start", "agent_end", "turn_start", "turn_end", "tool_execution_start", "tool_execution_end"].includes(event.type)) store.update("pi_lifecycle", { taskId: task.id, sessionId, event: event.type }, () => {});
      },
    });
    store.update("role_completed", { taskId: task.id, sessionId, instanceId: result.instanceId, turns: result.turns }, s => {
      s.tasks.find((t: any) => t.id === task.id).executionStatus = "succeeded";
      Object.assign(s.roleSessions.find((a: any) => a.id === sessionId), { instanceId: result.instanceId, turns: result.turns, outputRepairs: result.outputRepairs });
    });
    return result;
  } catch (error) {
    store.update("role_failed", { taskId: task.id, sessionId, error: String(error) }, s => {
      Object.assign(s.tasks.find((t: any) => t.id === task.id), { executionStatus: options.signal?.aborted ? "cancelled" : "failed", taskOutcome: "unresolved" });
    }); throw error;
  }
}

/** 每轮路线仍由真正的 Planner 提交；宿主只负责版本、依赖与有界调度。 */
export async function runSimpleBranch(store: RunStore, branchId: string, options: Pick<SolveOptions, "driverFactory" | "signal">) {
  const initial = store.snapshot(), branch = initial.branches.find((b: any) => b.id === branchId);
  for (let round = 1; round <= initial.maxPlanningRounds; round++) {
    const s = store.snapshot(), parent = s.plans.filter((p: any) => p.branchId === branchId).at(-1);
    const planner = makeTask(s, "orchestrator", branch, `planner-${round}`, `planning-${branch.id}-${round}`);
    if (s.completedPlanningTasks?.includes(planner.id)) continue;
    const existing = s.tasks.find((t: Task) => t.id === planner.id);
    const feedback = s.planningFeedback?.[planner.id] ?? { round, parentPlanId: parent?.id ?? null, repairClaims: s.claims.filter((c: any) => c.branchId === branchId && c.kind !== "established").map((c: any) => ({ id: c.id, version: c.version, validityStatus: c.validityStatus, coverage: c.coverage })), reviews: s.reviews.filter((r: any) => r.branchId === branchId), conflicts: (s.conflicts ?? []).filter((c: any) => c.branchId === branchId) };
    if (!existing) {
      const roundReservation = reserve(store, branchId, "planning_round", { planningRounds: 1 }, s => { s.tasks.push(planner); s.planningFeedback ??= {}; s.planningFeedback[planner.id] = feedback; }); settle(store, roundReservation, { planningRounds: 1 }, "scheduled_planning_round");
    }
    let acceptedPlan: string | undefined;
    await executeTask(store, planner, options, payload => { const result = submitPlan(store, planner, payload); acceptedPlan = result.id; return result; }, feedback);
    acceptedPlan ??= store.snapshot().tasks.find((t: Task) => t.id === planner.id)?.outputIds.find((id: string) => store.snapshot().plans.some((p: any) => p.id === id));
    if (!acceptedPlan) throw new Error("Planner did not persist a valid plan");
    while (true) {
    const state = store.snapshot(), pending = state.tasks.filter((t: Task) => t.planId === acceptedPlan && t.executionStatus === "pending") as Task[];
    if (!pending.length) break;
    const ready = pending.filter(t => taskReady(state, t));
    if (!ready.length) throw new Error("Plan has unsatisfied or stale dependencies");
      await settleConcurrent(ready.map(async task => {
        await executeTask(store, task, options, payload => task.role === "solver" ? submitCandidate(store, task, payload) : submitReview(store, task, payload), state.taskTargets?.[task.id] ? { claimId: state.taskTargets[task.id] } : feedback);
        if (task.role === "solver") await reviewCandidates(store, task.id, options);
      }));
    }
    for (const task of store.snapshot().tasks.filter((t: Task) => t.planId === acceptedPlan && t.role === "solver" && t.executionStatus === "succeeded")) await reviewCandidates(store, task.id, options);
    store.update("planning_round_completed", { taskId: planner.id }, s => { s.completedPlanningTasks ??= []; if (!s.completedPlanningTasks.includes(planner.id)) s.completedPlanningTasks.push(planner.id); });
    const after = store.snapshot();
    if (after.claims.some((c: any) => c.branchId === branchId && c.scope === "original_goal" && c.kind === "established" && c.validityStatus === "current") || after.refutedProblemIds?.includes(branch.problemId)) return;
    if (recordProgress(store, branchId)) return;
    store.update("replanning_requested", { branchId, planId: acceptedPlan, round, reason: "original_goal_has_remaining_obligations" }, () => {});
  }
  store.update("planning_limit_reached", { branchId, limit: initial.maxPlanningRounds }, s => { s.branchTermination ??= {}; s.branchTermination[branchId] = "planning_round_limit"; });
}

async function reviewCandidates(store: RunStore, solverId: string, options: Pick<SolveOptions, "driverFactory" | "signal">) {
  const candidates = store.snapshot().claims.filter((c: any) => c.authorTaskId === solverId && c.validityStatus === "current");
  for (const claim of candidates) {
    if (claim.kind === "established") continue;
    const solver = store.snapshot().tasks.find((t: Task) => t.id === claim.authorTaskId);
    const branch = store.snapshot().branches.find((b: any) => b.id === claim.branchId);
    const reviewTasks = (["skeptic", "verifier"] as Role[]).map(role => makeTask(store.snapshot(), role, branch, `${role}-${claim.id}`, solver.planId, [solver.id]));
    const missing = reviewTasks.filter(task => !store.snapshot().tasks.some((t: Task) => t.id === task.id));
    if (missing.length) store.update("reviews_scheduled", { claimId: claim.id }, s => { s.tasks.push(...missing); });
    await settleConcurrent(reviewTasks.map(task => executeTask(store, task, options, async payload => {
      const result = submitReview(store, task, payload);
      if ((payload.counterexamples?.length || payload.counterexampleEvidenceIds?.length) && store.snapshot().claims.find((c: any) => c.id === claim.id)?.validityStatus === "current") {
        await checkClaim(store, claim.id, { ...scopeFor(store, task), signal: options.signal }, { counterexampleOnly: true });
      }
      return result;
    }, { claimId: claim.id, claimVersion: claim.version })));
    if (store.snapshot().claims.find((c: any) => c.id === claim.id)?.validityStatus === "current") await checkClaim(store, claim.id, { ...scopeFor(store, reviewTasks[1]!), signal: options.signal });
  }
}

export async function finishBranches(store: RunStore, options: Pick<SolveOptions, "driverFactory" | "signal">) {
  for (const branch of store.snapshot().branches.filter((b: any) => b.validityStatus === "current" && b.coverage === "pending")) {
    const problem = store.snapshot().problems.find((p: any) => p.id === branch.problemId);
    branchParameters(store, problem, store.snapshot().maxBranches ?? 4);
  }
  for (const branch of store.snapshot().branches.filter((b: any) => b.validityStatus === "current" && b.coverage === "pending")) {
    if (store.snapshot().strategy === "single") await runSingleBranch(store, branch.id, options);
    else await runSimpleBranch(store, branch.id, options);
    store.update("branch_completed", { branchId: branch.id }, s => {
      s.branches.find((b: any) => b.id === branch.id).coverage = s.claims.some((c: any) => c.branchId === branch.id && c.scope === "original_goal" && c.kind === "established" && c.validityStatus === "current") || s.refutedProblemIds?.includes(branch.problemId) ? "complete" : "partial";
    });
  }
  store.update("run_completed", {}, s => {
    const branches = s.branches.filter((b: any) => b.validityStatus === "current");
    s.lifecycle = "completed"; s.mathematicalOutcome = branches.length && branches.every((b: any) => b.coverage === "complete") && !s.interpretationCoverage?.uncovered && !s.parameterCoverage?.some((p: any) => p.uncovered > 0) ? "established" : s.claims.length ? "partial" : "unresolved";
    if (s.mathematicalOutcome === "established" && s.refutedProblemIds?.length) s.mathematicalOutcome = "refuted";
    s.terminationReason = s.mathematicalOutcome === "established" ? "original_goal_established" : s.mathematicalOutcome === "refuted" ? "original_proposition_refuted" : "routes_finished_with_gaps";
  });
}

export function failRun(store: RunStore, error: unknown, signal?: AbortSignal) {
  store.update("run_failed", { error: String(error) }, s => { const timeLimit = /deadline|active_time|TimeoutError/.test(String(signal?.reason ?? error)); const budgetLimit = s.budgetStop?.length || error instanceof BudgetError || timeLimit; s.lifecycle = signal?.aborted && !timeLimit ? "cancelled" : budgetLimit ? "completed" : "failed"; s.terminationReason = timeLimit ? "time_budget_exhausted" : signal?.aborted ? "cancelled" : budgetLimit ? "budget_exhausted" : "execution_failure"; s.error = String(error); });
  const action = controlFor(store)?.action;
  if (action) store.update("control_completed", { action }, s => {
    s.lifecycle = action === "pause" ? "paused" : "cancelled"; s.terminationReason = action === "pause" ? "pause_requested" : "cancelled";
    for (const task of s.tasks) if (task.executionStatus === "running" || action === "cancel" && ["pending", "blocked"].includes(task.executionStatus)) task.executionStatus = "cancelled";
  });
}

export async function createRun(options: SolveOptions, mode: "solve" | "research") {
  const config = configurationForOptions(options, "solve"), { provider: _provider, runRoot: _root, schemaVersion: _schema, interpretations, ...runtime } = config;
  options = { ...options, ...runtime, config, domainChoices: interpretations };
  const budget = options.budget ?? defaultBudget(); validateBudget(budget);
  if (options.retry && (!Number.isSafeInteger(options.retry.maxAttempts) || options.retry.maxAttempts < 1 || options.retry.maxAttempts > 5 || !Number.isSafeInteger(options.retry.baseDelayMs) || options.retry.baseDelayMs < 0 || options.retry.baseDelayMs > 10000)) throw new Error("Invalid bounded retry policy");
  if (options.deadline && !Number.isFinite(Date.parse(options.deadline)) || options.activeTimeLimitMs !== undefined && (!Number.isSafeInteger(options.activeTimeLimitMs) || options.activeTimeLimitMs < 1)) throw new Error("Invalid deadline/active time limit");
  if (existsSync(options.directory)) { if (readdirSync(options.directory).length) throw new Error("New run directory must be empty; use resume for existing runs"); }
  else mkdirSync(options.directory, { recursive: true, mode: 0o700 });
  const lock = new RunLock(options.directory), store = new RunStore(options.directory, false, redactor((options.redactEnvNames ?? []).map(name => process.env[name] ?? ""), process.env, { preserveStructuralPaths: true }));
  store.onCommit = options.onEvent;
  const runId = options.runId ?? `run-${randomUUID()}`;
  if (!/^run-[a-zA-Z0-9-]{1,80}$/.test(runId)) { store.close(); lock.release(); throw new Error("Invalid run ID"); }
  let stopControl: (() => void) | undefined;
  try {
    const problem = createProblem(options.problem, runId, mode);
    const branch = parseRecord("Branch", { schemaVersion: 1, id: `${runId}-branch1`, runId, problemId: problem.id, version: 1, assumptions: problem.assumptions, coverage: "pending", validityStatus: "current" });
    store.initialize({ runId, identity: runtimeIdentity(), seed: options.seed ?? 1, maxBranches: options.maxBranches ?? 4, maxPlanningRounds: options.maxPlanningRounds ?? 2, stagnationLimit: options.stagnationLimit ?? 2, budget, concurrency: options.concurrency ?? { roles: 4, models: 2 }, inputDigest: digest(options.problem), originalInput: { text: options.problem.original, sha256: digest(options.problem.original) }, lifecycle: "created", mathematicalOutcome: "unresolved", terminationReason: null, problems: [problem], branches: [branch], tasks: [], plans: [], claims: [], reviews: [], attempts: [], evidence: [], artifacts: [], actions: [], roleSessions: [], acceptedClaimIds: [], answers: {} });
    store.update("configuration_sealed", {}, s => { s.execution = "bounded"; s.strategy = options.strategy ?? "multi"; s.config = options.config ?? null; s.permissions = options.permissions ?? null; s.redactEnvNames = options.redactEnvNames ?? []; s.retry = options.retry ?? { maxAttempts: 2, baseDelayMs: 50 }; s.activeTimeLimitMs = options.activeTimeLimitMs ?? null; s.deadline = options.deadline ?? null; s.toolVersions = { math_calculate: WORKER_VERSION }; s.configurationDigest = digest(configuration(s)); });
    try {
      if (problem.ambiguities.length && options.unattended) branchInterpretations(store, problem, options.maxBranches, options.domainChoices);
      else if (problem.ambiguities.length) {
        store.update("clarification_required", { questions: problem.ambiguities }, s => { s.lifecycle = "awaiting_input"; s.terminationReason = "material_ambiguity"; s.clarification = { problemId: problem.id, questions: problem.ambiguities }; });
        exportRun(store); return store.snapshot();
      }
      store.update("run_started", {}, s => { s.lifecycle = "running"; s.retry = options.retry ?? { maxAttempts: 2, baseDelayMs: 50 }; s.activeTimeLimitMs = options.activeTimeLimitMs ?? null; s.deadline = options.deadline ?? null; });
      const control = options.control ?? new RunControl(); attachControl(store, control);
      stopControl = watchControlChannel(store, control);
      clockTransition(store, true);
      options = { ...options, signal: combinedSignal(options.signal, timeSignal(store.snapshot()), control.signal) };
      await finishBranches(store, options);
    } catch (error) {
      failRun(store, error, options.signal);
    }
    clockTransition(store, false); store.verify(); exportRun(store); return store.snapshot();
  } finally { stopControl?.(); controlFor(store)?.detach(); store.close(); lock.release(); }
}

export const solve = (options: SolveOptions) => createRun(options, "solve");
export { research } from "./research.js";
export const singleSolve = (options: SolveOptions) => createRun({ ...options, strategy: "single", execution: { ...options.execution, mode: "bounded" } }, "solve");

async function runSingleBranch(store: RunStore, branchId: string, options: Pick<SolveOptions, "driverFactory" | "signal">) {
  const initial = store.snapshot(), branch = initial.branches.find((b: any) => b.id === branchId);
  for (let round = 1; round <= initial.maxPlanningRounds; round++) {
    const task = makeTask(store.snapshot(), "solver", branch, `single-${round}`, `single-${branch.id}`);
    if (!store.snapshot().tasks.some((t: Task) => t.id === task.id)) {
      const reservation = reserve(store, branchId, "single_round", { planningRounds: 1 }, s => { s.tasks.push(task); });
      settle(store, reservation, { planningRounds: 1 }, "single_solver_round");
    }
    await executeTask(store, task, options, payload => submitCandidate(store, task, payload), { baseline: "single_solver_shared_deterministic_gate", round });
    for (const claim of store.snapshot().claims.filter((c: any) => c.authorTaskId === task.id && c.validityStatus === "current" && c.kind !== "established")) {
      await checkClaim(store, claim.id, { ...scopeFor(store, task), signal: options.signal }, { independentReview: false });
    }
    const after = store.snapshot();
    if (after.claims.some((c: any) => c.branchId === branchId && c.scope === "original_goal" && c.kind === "established" && c.validityStatus === "current") || after.refutedProblemIds?.includes(branch.problemId)) return;
    if (recordProgress(store, branchId)) return;
  }
}
