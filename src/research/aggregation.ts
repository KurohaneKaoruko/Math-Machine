import { ResearchPlanManager } from "./orchestration.js";
import { type ResearchTask } from "./workbench-schemas.js";
import { WorkbenchStore } from "../storage/workbench-store.js";

export interface TaskFinding { sourceTaskId: string; subproblemId?: string; goal: string; status: ResearchTask["status"]; evidenceIds: string[]; claim?: string; conclusion?: string; failure?: string; truncated: boolean }
export interface FindingConflict { claim: string; findings: Array<Pick<TaskFinding, "sourceTaskId" | "status">>; truncated: boolean }
export interface ResearchSummary { planId: string; revision: number; planStatus: string; status: "completed" | "partial" | "budget_exhausted" | "cancelled"; findings: TaskFinding[]; totalFindings: number; omittedTaskIds: string[]; conflicts: FindingConflict[]; totalConflicts: number; truncated: boolean; incompleteTaskIds: string[]; missingSubproblemIds: string[]; contentUntrusted: true; verificationBoundary: string }

function asString(value: unknown) { return typeof value === "string" && value.trim() ? value : undefined; }

export class ResearchAggregator {
  constructor(private readonly store: WorkbenchStore, private readonly plans: ResearchPlanManager) {}

  summarize(planId: string): ResearchSummary {
    const plan = this.plans.status(planId), revision = plan.revision ?? 1, tasks = this.store.listTasks(plan.workspaceId, plan.id).filter(task => (task.planVersion ?? 1) === revision);
    const findings = tasks.slice(0, 32).map(task => {
      const output = task.output && typeof task.output === "object" && !Array.isArray(task.output) ? task.output as Record<string, unknown> : {};
      const claim = asString(output.claim), conclusion = asString(output.conclusion), failure = asString(output.failure);
      return { sourceTaskId: task.id, subproblemId: task.subproblemId, goal: task.goal.slice(0, 160), status: task.status, evidenceIds: task.evidenceIds.slice(0, 8), claim: claim?.slice(0, 160), conclusion: conclusion?.slice(0, 600), failure: failure?.slice(0, 256), truncated: task.goal.length > 160 || (claim?.length ?? 0) > 160 || (conclusion?.length ?? 0) > 600 || (failure?.length ?? 0) > 256 || task.evidenceIds.length > 8 } satisfies TaskFinding;
    });
    const byClaim = new Map<string, Array<{ task: ResearchTask; conclusion: string }>>();
    for (const task of tasks) {
      const output = task.output as Record<string, unknown> | null | undefined, claim = asString(output?.claim), conclusion = asString(output?.conclusion);
      // Compare complete explicit claims/conclusions, not their shortened previews or missing values.
      if (claim && conclusion) byClaim.set(claim, [...(byClaim.get(claim) ?? []), { task, conclusion }]);
    }
    const allConflicts = [...byClaim.entries()].filter(([, values]) => new Set(values.map(item => item.conclusion)).size > 1);
    const conflicts = allConflicts.slice(0, 16).map(([claim, values]) => ({ claim: claim.slice(0, 160), findings: values.slice(0, 16).map(({ task }) => ({ sourceTaskId: task.id, status: task.status })), truncated: claim.length > 160 || values.length > 16 }));
    const incompleteTaskIds = tasks.filter(task => !["succeeded"].includes(task.status)).map(task => task.id);
    const missingSubproblemIds = plan.subproblems.filter(problem => !tasks.some(task => task.subproblemId === problem.id || task.subproblemId === undefined && task.id.endsWith(`-${problem.id}`))).map(problem => problem.id);
    const status = plan.status === "cancelled" ? "cancelled" : plan.status === "budget_exhausted" ? "budget_exhausted" : incompleteTaskIds.length || missingSubproblemIds.length ? "partial" : "completed";
    // Reading a summary must never approve, pause, or finish a plan.
    return this.store.sanitize({ planId, revision, planStatus: plan.status, status, findings, totalFindings: tasks.length, omittedTaskIds: tasks.slice(32).map(task => task.id), conflicts, totalConflicts: allConflicts.length, truncated: tasks.length > 32 || findings.some(item => item.truncated) || allConflicts.length > 16 || conflicts.some(item => item.truncated), incompleteTaskIds, missingSubproblemIds, contentUntrusted: true, verificationBoundary: "执行完成不表示结论已证明；汇总仅含前 32 项任务的结论预览，完整内容请按任务 ID 复查。冲突检测仅比较显式相同 claim 的不同非空结论，不是语义一致性或证明检查。" });
  }
}
