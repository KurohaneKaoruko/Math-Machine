import { randomUUID } from "node:crypto";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { scriptedDriver } from "./runner.js";
import { originalRequest } from "../verification/gate.js";
import type { DriverFactory } from "../workflow/solve.js";

/** 显式 Mock 演示工厂，不是真实模型、规则回退或质量评估 oracle。工具结果来自实际 worker。 */
const buildDemoDriver: DriverFactory = (task, context) => {
  const call = (name: string, args: any) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
  const providerId = (role: string) => context.research ? "math-machine-research-mock" : `mock-${role}-${randomUUID()}`;
  const done = fauxAssistantMessage('{"submitted":true}');
  if (task.role === "orchestrator") {
    const plan = { ...((context.feedback as any)?.parentPlanId ? { parentPlanId: (context.feedback as any).parentPlanId } : {}), reason: "Mock 计划：独立求解并审查", nodes: [{ key: "solve", role: "solver", goal: task.goal, dependsOn: [], inputEvidenceIds: [], allowedTools: ["math_calculate"], expectedOutput: "精确候选或能力缺口" }] };
    const route = context.research?.route, feedback = context.feedback as any;
    const payload = route ? { plan, diagnosis: { routeId: route.id, expectedRouteRevision: feedback.expectedRouteRevision, validityGeneration: feedback.validityGeneration, summary: "离线 Mock 按公开缺口继续；不是自主数学发现", gaps: [], sourceRefs: [], action: "continue" } } : plan;
    return scriptedDriver([call("submit_plan", payload), done], providerId("planner"));
  }
  if (task.role === "solver") {
    const request = originalRequest(context.problem);
    const candidate = (evidenceIds: string[], values: any[], solutionKind = "finite") => {
      const payload = { statement: "Mock 候选；请以实际证书核对", derivation: ["读取实际数学计算的结构化结果。"], conditions: context.branch.assumptions, scope: "original_goal", kind: "candidate", dependsOn: [], evidenceIds, values, solutionKind };
      if (context.problem.mode !== "research" || context.research && context.problem.goal.kind !== "explore") return call("submit_candidate", payload);
      const research = { equivalentRewrites: ["原表达式保留；无执行证书的等价改写不当成已证明。"], boundaryExploration: ["工具结果仅覆盖显式范围与端点。"], auxiliaryConjectures: ["有限样本不排除更远处反例。"], experiments: ["证据引用对应实际 worker 输出。"], failedRoutes: ["没有通用证明内核。"], nextSteps: ["扩大有界反例搜索；寻找一般证明或实际形式化检查。"] };
      return fauxAssistantMessage([
        fauxToolCall("submit_candidate", { ...payload, kind: "observation", statement: "显式有限范围的计算观察", research }),
        fauxToolCall("submit_candidate", { ...payload, kind: "conjecture", statement: "待证的原无限域猜想", research }),
        fauxToolCall("submit_candidate", { ...payload, kind: "open_question", statement: "一般证明或反例仍待研究", research }),
      ], { stopReason: "toolUse" });
    };
    if (!request) return scriptedDriver([candidate([], []), done], providerId("solver"));
    return scriptedDriver([call("math_calculate", { problemId: task.problemId, branchId: task.branchId, request }), transcript => {
      const messages = transcript.messages as any[];
      const result = messages.filter(m => m.role === "toolResult").at(-1);
      let parsed: any;
      try { parsed = JSON.parse(result.content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("")); } catch { parsed = {}; }
      return candidate(parsed.evidenceId ? [parsed.evidenceId] : [], parsed.result?.values ?? (context.problem.goal.kind === "disprove" ? parsed.result?.counterexamples : parsed.result?.witnesses) ?? [], parsed.result?.solutionKind ?? "finite");
    }, done], providerId("solver"));
  }
  const claimId = (context.feedback as any)?.claimId ?? context.claims.at(-1)?.id;
  return scriptedDriver([call("submit_review", { claimId, verdict: "accepted", checkedObligations: ["Mock 意见；宿主仍须独立检查"], gaps: [], suggestions: [], counterexampleEvidenceIds: [] }), done], providerId(task.role));
};
export const demoDriverFactory: DriverFactory = (task, context) => {
  const driver = buildDemoDriver(task, context);
  // faux 默认窗口并非真实模型能力；持续演示明确声明模拟窗口，仍遵守配置完整请求上限。
  return context.research ? { ...driver, model: { ...driver.model, contextWindow: 1048576 } } : driver;
};
