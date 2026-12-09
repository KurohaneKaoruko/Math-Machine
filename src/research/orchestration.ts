import { randomUUID } from "node:crypto";
import { parseWorkbenchRecord, type ResearchPlan } from "./workbench-schemas.js";
import { WorkbenchStore } from "../storage/workbench-store.js";
import { audit, inspect, requestControl, validateResourceGrant } from "../api/inspection.js";

const MAX_DEPTH = 8;
const MAX_SUBPROBLEMS = 128;
const PLAN_ID = /^plan-[A-Za-z0-9-]{1,80}$/;

export interface PlanInput {
  id?: string; runId?: string; goal: string;
  subproblems: Array<{ id?: string; goal: string; dependsOn?: string[]; successCriteria: string[]; unknowns?: string[]; allowedTools?: string[]; depth?: number }>;
  successCriteria: string[]; unknowns?: string[]; budget?: ResearchPlan["budget"];
}

function timestamp() { return new Date().toISOString(); }
function defaultBudget(): ResearchPlan["budget"] { return { maxTasks: 32, maxConcurrent: 4, maxTurnsPerTask: 16, maxTimeMs: 4 * 60 * 60 * 1000 }; }
function idPart(value: string) { return value.replace(/[^A-Za-z0-9-]/g, "-").slice(0, 60) || "subproblem"; }

export class ResearchPlanManager {
  constructor(private readonly store: WorkbenchStore) {}

  create(workspaceId: string, input: PlanInput) {
    const time = timestamp();
    const plan: ResearchPlan = {
      schemaVersion: 1, id: input.id ?? `plan-${randomUUID()}`, workspaceId, ...(input.runId ? { runId: input.runId } : {}), version: 1, revision: 1, goal: input.goal,
      subproblems: input.subproblems.map((item, index) => ({ id: item.id ?? `${idPart(input.id ?? "subproblem")}-${index + 1}`, goal: item.goal, dependsOn: item.dependsOn ?? [], successCriteria: item.successCriteria, unknowns: item.unknowns ?? [], allowedTools: item.allowedTools ?? ["math_calculate"], depth: item.depth ?? 0 })),
      successCriteria: input.successCriteria, unknowns: input.unknowns ?? [], budget: input.budget ?? defaultBudget(), status: "draft", createdAt: time, updatedAt: time, cancelReason: null,
    };
    this.validate(plan);
    if (this.store.listPlans(workspaceId).some(existing => existing.id === plan.id)) throw new Error("研究计划 ID 已存在");
    return this.store.savePlan(plan, "plan_created");
  }

  edit(planId: string, expectedVersion: number, patch: Partial<Pick<ResearchPlan, "goal" | "subproblems" | "successCriteria" | "unknowns" | "budget">>) {
    const current = this.require(planId);
    if (current.version !== expectedVersion) throw new Error("研究计划版本已变化");
    if (!["draft", "paused"].includes(current.status)) throw new Error("当前计划状态不允许编辑");
    const next = { ...current, ...patch, status: "draft", version: current.version + 1, revision: (current.revision ?? 1) + 1, updatedAt: timestamp() } as ResearchPlan;
    this.validate(next);
    return this.store.savePlan(next, "plan_edited");
  }

  approve(planId: string, expectedVersion: number) {
    const current = this.require(planId);
    if (current.version !== expectedVersion) throw new Error("研究计划版本已变化");
    if (!["draft", "paused", "budget_exhausted"].includes(current.status)) throw new Error("只有草稿或已停止的计划可以批准");
    return this.store.savePlan({ ...current, version: current.version + 1, status: "approved", updatedAt: timestamp() }, "plan_approved");
  }

  cancel(planId: string, reason = "用户取消") {
    const current = this.require(planId);
    if (["completed", "cancelled"].includes(current.status)) return current;
    return this.store.savePlan({ ...current, version: current.version + 1, status: "cancelled", cancelReason: reason, updatedAt: timestamp() }, "plan_cancelled");
  }

  status(planId: string) { return this.require(planId); }
  list(workspaceId: string) { return this.store.listPlans(workspaceId); }
  setStatus(planId: string, status: ResearchPlan["status"]) {
    const current = this.require(planId);
    if (current.status === "cancelled" || current.status === "completed") return current;
    return this.store.savePlan({ ...current, version: current.version + 1, status, updatedAt: timestamp() }, "plan_status_changed");
  }
  linkRun(planId: string, runId: string, directory: string) {
    const snapshot = inspect(directory) as { runId?: string };
    if (snapshot.runId !== runId) throw new Error("研究运行 ID 与计划不匹配");
    const current = this.require(planId);
    return this.store.savePlan({ ...current, runId, version: current.version + 1, updatedAt: timestamp() }, "plan_run_linked");
  }
  linkedRun(planId: string, directory: string) {
    const plan = this.require(planId); if (!plan.runId) throw new Error("研究计划尚未关联结构化运行");
    const snapshot = inspect(directory) as { runId?: string }; if (snapshot.runId !== plan.runId) throw new Error("关联运行 ID 不匹配"); return snapshot;
  }
  controlLinkedRun(planId: string, directory: string, action: "pause" | "cancel") { this.linkedRun(planId, directory); return requestControl(directory, action); }
  validateLinkedGrant(planId: string, directory: string, grant: unknown) { this.linkedRun(planId, directory); return validateResourceGrant(directory, grant); }
  async auditLinkedRun(planId: string, directory: string) { this.linkedRun(planId, directory); return audit(directory, { exports: true }); }

  private require(planId: string) { if (!PLAN_ID.test(planId)) throw new Error("Invalid plan id"); const plan = this.store.getPlan(planId); if (!plan) throw new Error("研究计划不存在"); return plan; }

  private validate(plan: ResearchPlan) {
    parseWorkbenchRecord("ResearchPlan", plan);
    if (!PLAN_ID.test(plan.id)) throw new Error("研究计划 ID 格式不正确");
    if (plan.subproblems.length > MAX_SUBPROBLEMS || plan.subproblems.length > plan.budget.maxTasks) throw new Error("研究计划子问题数量超过预算");
    if (plan.budget.maxConcurrent > plan.budget.maxTasks) throw new Error("并发预算不能超过任务预算");
    const ids = new Set<string>();
    for (const item of plan.subproblems) {
      if (ids.has(item.id)) throw new Error(`重复的子问题 ID: ${item.id}`); ids.add(item.id);
      if (item.depth > MAX_DEPTH) throw new Error("研究计划递归深度超过上限");
      for (const dependency of item.dependsOn) if (!plan.subproblems.some(candidate => candidate.id === dependency)) throw new Error(`子问题依赖不存在: ${dependency}`);
    }
    const visiting = new Set<string>(), visited = new Set<string>();
    const visit = (id: string) => { if (visiting.has(id)) throw new Error("研究计划依赖不能形成循环"); if (visited.has(id)) return; visiting.add(id); const node = plan.subproblems.find(item => item.id === id)!; node.dependsOn.forEach(visit); visiting.delete(id); visited.add(id); };
    plan.subproblems.forEach(item => visit(item.id));
  }
}
