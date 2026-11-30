import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { createProblem } from "../../src/domain/problems.js";
import { parseRecord } from "../../src/domain/schemas.js";
import { parseConfig, type HarnessConfig } from "../../src/runtime/config.js";
import { ResearchStore } from "../../src/storage/research-store.js";
import { initializeResearchAuthorization } from "../../src/research/authorization.js";
import { proposeResearchRoute } from "../../src/research/agenda.js";
import { resolveExecutionPolicy } from "../../src/research/policy.js";
import { prepareResearchSemantics } from "../../src/research/semantics.js";
import { researchConfiguration, researchConfigurationDigest } from "../../src/research/configuration.js";
import type { DriverFactory, ProblemInput } from "../../src/workflow/solve.js";
import { equation } from "./problems.js";
import { researchHead, scriptedResearchDriver } from "./research.js";

export function researchEngineFixture(execution: HarnessConfig["execution"] = {}, input: ProblemInput = equation, extra: Partial<HarnessConfig> = {}) {
  const problem = createProblem(input, "run-engine", "research"), branch = parseRecord("Branch", { schemaVersion: 1, id: "b", runId: problem.runId, problemId: problem.id, version: 1, assumptions: problem.assumptions, coverage: "pending", validityStatus: "current" });
  const config = parseConfig({ schemaVersion: 1, runRoot: "runs", provider: { mode: "mock" }, ...extra, execution: { ...execution, epoch: { planningRounds: 1, ...execution.epoch } } });
  const store = new ResearchStore(mkdtempSync(join(tmpdir(), "mm-research-engine-"))), head = researchHead(problem.runId); head.rootProblemId = problem.id; head.configurationDigest = researchConfigurationDigest(config);
  store.initialize(head, [{ kind: "problem", id: problem.id, data: problem }, { kind: "branch", id: branch.id, data: branch }]);
  initializeResearchAuthorization(store, resolveExecutionPolicy(config, "research"));
  store.transact("engine_config_fixture", {}, tx => tx.put("configuration", "configuration", researchConfiguration(config)));
  prepareResearchSemantics(store);
  const proposal = { problemId: problem.id, branchId: branch.id, goal: "核验完整原目标", method: "direct" as const, parameters: { strategy: "initial" }, assumptions: branch.assumptions, dependsOn: [], reason: "内部工程验收，不代表模型研究质量", obligation: problem.goal.obligations[0]!, sourceRefs: [] };
  const route = proposeResearchRoute(store, proposal).result.route;
  return { store, problem, branch, route, proposal, config };
}
/** 晚期答案与换路均为显式脚本；Pi 路径真实，不能据此声称模型自己发现了解法。 */
export function researchEngineDriver(store: ResearchStore, acceptedAt = Infinity, changeRoutes = true, providerId?: string): DriverFactory {
  return (task, context) => {
    let name: string, payload: any;
    if (task.role === "orchestrator") {
      name = "submit_plan"; const feedback = context.feedback as any, route = context.research!.route!;
      const ref = context.research!.references.find(ref => ref.kind === "route" && ref.id === route.id)!;
      const sources = route.stagnantRounds ? [ref] : [];
      payload = { plan: { ...(feedback.parentPlanId ? { parentPlanId: feedback.parentPlanId } : {}), inputVersion: task.inputVersion, reason: "来源明确的有界计划", nodes: [{ key: "solve", role: "solver", goal: "精确原目标候选；未审查前不作结论", dependsOn: [], inputEvidenceIds: [], allowedTools: ["math_calculate", "research_read"], expectedOutput: "公开候选和验证缺口" }] },
        diagnosis: { routeId: route.id, expectedRouteRevision: feedback.expectedRouteRevision, validityGeneration: feedback.validityGeneration, summary: `依据公开路线状态进行第 ${store.head().epochNumber} 周期诊断`, gaps: route.stagnantRounds ? [context.problem.goal.obligations[0]] : [], sourceRefs: sources, action: changeRoutes ? "repair" : "continue",
          ...(changeRoutes ? { nextRoute: { problemId: task.problemId, branchId: task.branchId, goal: "带结构变化的后继路线", method: "cases", parameters: { fixtureEpoch: store.head().epochNumber }, assumptions: context.branch.assumptions, dependsOn: [], parentRouteId: route.id, obligation: context.problem.goal.obligations[0], sourceRefs: sources, reason: `公开诊断来源 ${route.id}` } } : {}) } };
    } else if (task.role === "solver") {
      name = "submit_candidate"; payload = { statement: "精确候选 x=±1；完整性由独立门禁检查", derivation: ["x²−1=(x−1)(x+1)"], conditions: context.branch.assumptions, scope: "original_goal", kind: "candidate", evidenceIds: [], dependsOn: [], values: [{ kind: "integer", value: "-1" }, { kind: "integer", value: "1" }] };
    } else {
      name = "submit_review"; const feedback = context.feedback as any, accepted = store.head().epochNumber >= acceptedAt;
      payload = { claimId: feedback.claimId, verdict: accepted ? "accepted" : "inconclusive", checkedObligations: [], gaps: accepted ? [] : ["离线 fixture 尚未给出独立审查通过，不代表真实数学困难"], suggestions: [], counterexampleEvidenceIds: [] };
    }
    return scriptedResearchDriver([fauxAssistantMessage([fauxToolCall(name, payload)], { stopReason: "toolUse" }), fauxAssistantMessage([fauxText('{"submitted":true}')])], providerId ?? `engine-${task.id}`);
  };
}
