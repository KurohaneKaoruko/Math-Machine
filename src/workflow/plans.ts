import { compile } from "@earendil-works/pi-schema";
import { PlanSubmissionSchema, type PlanSubmission } from "../agents/roles.js";
import { parseRecord, type Task } from "../domain/schemas.js";
import { RunStore, digest } from "../storage/store.js";
import { requireTaskScope, validateProofGraph } from "../verification/graph.js";
import { makeTask } from "./tasks.js";

export function submitPlan(store: RunStore, planner: Task, payload: PlanSubmission) {
  if (planner.role !== "orchestrator" || !compile(PlanSubmissionSchema).check(payload)) throw new Error("Invalid plan submission/role");
  const state = store.snapshot(); requireTaskScope(state, planner);
  const actionKey = digest({ taskId: planner.id, inputDigest: planner.inputDigest, payload });
  const previous = state.actions.find((a: any) => a.key === actionKey);
  if (previous) return { id: previous.outputId };
  const branch = state.branches.find((b: any) => b.id === planner.branchId && b.validityStatus === "current");
  const problem = state.problems.find((p: any) => p.id === planner.problemId);
  if (!branch || branch.problemId !== problem.id || planner.inputVersion !== problem.version) throw new Error("Stale plan problem/branch version");
  const prior = state.plans.filter((p: any) => p.branchId === branch.id).at(-1);
  if ((payload.parentPlanId ?? null) !== (prior?.id ?? null)) throw new Error("Plan parent must be the current plan version");
  if (payload.inputVersion !== undefined && payload.inputVersion !== problem.version) throw new Error("Stale proposed input version");
  const version = (prior?.version ?? 0) + 1, planId = `plan-${digest({ planner: planner.id, version, payload }).slice(0,40)}`;
  const keys = new Set(payload.nodes.map(n => n.key));
  if (keys.size !== payload.nodes.length) throw new Error("Duplicate plan node key");
  const ids = new Map(payload.nodes.map(n => [n.key, makeTask(state, n.role, branch, n.key, planId).id]));
  const tasks = payload.nodes.map(node => {
    if (node.role === "orchestrator" || node.allowedTools.some(t => !planner.allowedTools.includes(t) || !(state.permissions?.[node.role] ?? ["math_calculate"]).includes(t) || t !== "math_calculate")) throw new Error("Plan attempts to escalate task permissions/recursive planning");
    if (node.dependsOn.some(k => !keys.has(k))) throw new Error("Plan dependency must name a node in this version, not an old task output");
    for (const id of node.inputEvidenceIds) {
      const e = state.evidence.find((e: any) => e.id === id);
      if (!e || e.runId !== state.runId || e.branchId !== branch.id || e.problemId !== problem.id || e.validityStatus !== "current") throw new Error("Invalid plan input evidence scope/currentness");
    }
    if (node.targetClaimId) {
      const c = state.claims.find((c: any) => c.id === node.targetClaimId);
      if (node.role === "solver" || !c || c.branchId !== branch.id || c.problemId !== problem.id || c.validityStatus !== "current") throw new Error("Invalid review task target");
    } else if (node.role !== "solver") throw new Error("Explicit reviewer nodes require targetClaimId");
    const task = { ...makeTask(state, node.role, branch, node.key, planId, [planner.id, ...node.dependsOn.map(k => ids.get(k)!)]), goal: node.goal, expectedOutput: node.expectedOutput, inputEvidenceIds: node.inputEvidenceIds, allowedTools: node.allowedTools };
    task.inputDigest = digest({ problem, assumptions: branch.assumptions, planId, node, dependsOn: task.dependsOn });
    return parseRecord("Task", task);
  });
  const plan = parseRecord("PlanRevision", { schemaVersion: 1, id: planId, runId: state.runId, problemId: problem.id, branchId: branch.id, version, ...(prior ? { parentId: prior.id } : {}), taskIds: tasks.map(t => t.id), reason: payload.reason });
  validateProofGraph({ ...state, tasks: [...state.tasks, ...tasks] });
  store.update("plan_submitted", { planId, version, parentId: prior?.id ?? null, reason: payload.reason }, s => {
    if (prior) for (const t of s.tasks) if (t.planId === prior.id && ["pending", "blocked"].includes(t.executionStatus)) { t.executionStatus = "cancelled"; t.taskOutcome = "unresolved"; }
    s.plans.push(plan); s.tasks.push(...tasks); s.planNodes ??= {}; s.planNodes[planId] = payload.nodes;
    s.taskTargets ??= {}; for (const node of payload.nodes) if (node.targetClaimId) s.taskTargets[ids.get(node.key)!] = node.targetClaimId;
    s.tasks.find((t: any) => t.id === planner.id).outputIds.push(planId);
    s.actions.push({ key: actionKey, outputId: planId });
  });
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
