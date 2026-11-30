import { parseRecord, type Role } from "../domain/schemas.js";
import { digest } from "../storage/store.js";
export function makeTask(state: any, role: Role, branch: any, key: string, planId: string, dependsOn: string[] = []) {
  const problem = state.problems.find((p: any) => p.id === branch.problemId);
  return makeScopedTask(state.runId, problem, role, branch, key, planId, dependsOn, state.permissions?.[role]);
}
export function makeScopedTask(runId: string, problem: any, role: Role, branch: any, key: string, planId: string, dependsOn: string[] = [], allowedTools: string[] = ["math_calculate"]) {
  return parseRecord("Task", { schemaVersion: 1, id: `task-${digest({ branchId: branch.id, key, planId }).slice(0,40)}`, runId, problemId: problem.id, branchId: branch.id, role,
    goal: problem.goal.statement, planId, dependsOn, inputVersion: problem.version, inputDigest: digest({ problem, branch, key, dependsOn }), inputEvidenceIds: [], allowedTools, expectedOutput: role === "solver" ? "候选及公开推导" : role === "orchestrator" ? "有界计划" : "原目标的独立审查", executionStatus: "pending", taskOutcome: "none", attemptIds: [], outputIds: [] });
}
