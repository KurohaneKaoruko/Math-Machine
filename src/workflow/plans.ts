import { compile } from "@earendil-works/pi-schema";
import { PlanSubmissionSchema, type PlanSubmission } from "../agents/roles.js";
import { parseRecord, type Task } from "../domain/schemas.js";
import { digest } from "../storage/store.js";
import { domainTransaction, requireDomainTask, validateDomainGraph, type DomainStore, type DomainRepository } from "../storage/domain-repository.js";
import { makeScopedTask } from "./tasks.js";

export function submitPlan(store: DomainStore, planner: Task, payload: PlanSubmission) {
  if (planner.role !== "orchestrator" || !compile(PlanSubmissionSchema).check(payload)) throw new Error("Invalid plan submission/role");
  return domainTransaction(store, "plan_submitted", { plannerId: planner.id }, repository => submitPlanToRepository(repository, planner, payload));
}
export function submitPlanToRepository(repository: DomainRepository, planner: Task, payload: PlanSubmission) {
  if (planner.role !== "orchestrator" || !compile(PlanSubmissionSchema).check(payload)) throw new Error("Invalid plan submission/role");
  const actionKey = digest({ taskId: planner.id, inputDigest: planner.inputDigest, payload });
  const { stored, problem: problemEntry, branch: branchEntry } = requireDomainTask(repository, planner);
  const previous = repository.action(actionKey);
  if (previous) return { id: previous.outputId };
  const branch = branchEntry.data, problem = problemEntry.data;
  if (!branch || branch.problemId !== problem.id || planner.inputVersion !== problem.version) throw new Error("Stale plan problem/branch version");
  const prior = repository.currentPlan(branch.id)?.data;
  if ((payload.parentPlanId ?? null) !== (prior?.id ?? null)) throw new Error("Plan parent must be the current plan version");
  if (payload.inputVersion !== undefined && payload.inputVersion !== problem.version) throw new Error("Stale proposed input version");
  const version = (prior?.version ?? 0) + 1, planId = `plan-${digest({ planner: planner.id, version, payload }).slice(0,40)}`;
  const keys = new Set(payload.nodes.map(n => n.key));
  if (keys.size !== payload.nodes.length) throw new Error("Duplicate plan node key");
  const ids = new Map(payload.nodes.map(n => [n.key, makeScopedTask(repository.runId, problem, n.role, branch, n.key, planId).id]));
  const tasks = payload.nodes.map(node => {
    if (node.role === "orchestrator" || node.allowedTools.some(t => !planner.allowedTools.includes(t) || !repository.permission(node.role).includes(t) || !repository.tools.includes(t))) throw new Error("Plan attempts to escalate task permissions/recursive planning");
    if (node.dependsOn.some(k => !keys.has(k))) throw new Error("Plan dependency must name a node in this version, not an old task output");
    for (const id of node.inputEvidenceIds) {
      const e = repository.get("evidence", id)?.data;
      if (!e || e.runId !== repository.runId || e.branchId !== branch.id || e.problemId !== problem.id || e.validityStatus !== "current") throw new Error("Invalid plan input evidence scope/currentness");
    }
    if (node.targetClaimId) {
      const c = repository.get("claim", node.targetClaimId)?.data;
      if (node.role === "solver" || !c || c.branchId !== branch.id || c.problemId !== problem.id || c.validityStatus !== "current") throw new Error("Invalid review task target");
    } else if (node.role !== "solver") throw new Error("Explicit reviewer nodes require targetClaimId");
    const task = { ...makeScopedTask(repository.runId, problem, node.role, branch, node.key, planId, [planner.id, ...node.dependsOn.map(k => ids.get(k)!)], repository.permission(node.role)), goal: node.goal, expectedOutput: node.expectedOutput, inputEvidenceIds: node.inputEvidenceIds, allowedTools: node.allowedTools };
    task.inputDigest = digest({ problem, assumptions: branch.assumptions, planId, node, dependsOn: task.dependsOn });
    return parseRecord("Task", task);
  });
  const plan = parseRecord("PlanRevision", { schemaVersion: 1, id: planId, runId: repository.runId, problemId: problem.id, branchId: branch.id, version, ...(prior ? { parentId: prior.id } : {}), taskIds: tasks.map(t => t.id), reason: payload.reason });
  if (prior) for (const id of prior.taskIds) {
    const entry = repository.get("task", id); if (!entry) throw new Error("Missing prior plan task");
    if (["pending", "blocked"].includes(entry.data.executionStatus)) repository.put("task", id, { ...entry.data, executionStatus: "cancelled", taskOutcome: "unresolved" }, entry.version);
  }
  repository.put("plan", plan.id, plan, null);
  for (const task of tasks) {
    repository.put("task", task.id, task, null);
    for (const id of task.dependsOn) repository.link("task", task.id, "task", id);
    for (const id of task.inputEvidenceIds) repository.link("task", task.id, "evidence", id);
  }
  repository.metadata("planNodes", planId, payload.nodes);
  for (const node of payload.nodes) if (node.targetClaimId) repository.metadata("taskTargets", ids.get(node.key)!, node.targetClaimId);
  repository.put("task", planner.id, { ...stored.data, outputIds: [...stored.data.outputIds, planId] }, stored.version);
  repository.setCurrentPlan(branch.id, planId); repository.saveAction(actionKey, planId);
  validateDomainGraph(repository, tasks.map(task => ["task", task.id]));
  return { id: planId };
}

export function taskReady(state: any, task: Task): boolean {
  if (task.executionStatus !== "pending" || state.staleTaskIds?.includes(task.id)) return false;
  const branch = state.branches.find((b: any) => b.id === task.branchId), problem = state.problems.find((p: any) => p.id === task.problemId);
  const plan = state.plans.filter((p: any) => p.branchId === task.branchId).at(-1);
  if (!branch || branch.validityStatus !== "current" || branch.problemId !== problem?.id || problem.version !== task.inputVersion || plan?.id !== task.planId) return false;
  return task.dependsOn.every(id => {
    const parent = state.tasks.find((t: any) => t.id === id);
    return parent?.executionStatus === "succeeded" && !state.staleTaskIds?.includes(id) && (parent.role === "orchestrator" || parent.planId === task.planId) && parent.outputIds.every((id: string) => {
      const output = [...state.claims, ...state.evidence].find((r: any) => r.id === id); return !output || output.validityStatus === "current";
    });
  }) && task.inputEvidenceIds.every(id => state.evidence.some((e: any) => e.id === id && e.validityStatus === "current" && e.branchId === task.branchId && e.problemId === task.problemId));
}
