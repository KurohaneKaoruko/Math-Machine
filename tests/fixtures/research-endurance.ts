import assert from "node:assert/strict";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { scriptedResearchDriver } from "./research.js";
import type { DriverFactory } from "../../src/workflow/solve.js";
import type { ResearchStore } from "../../src/storage/research-store.js";

/** 第 100 周期才注入精确原目标候选；前期为不同正整数处的实际有限实验，不是模型发现。 */
export function researchEnduranceDriver(store: ResearchStore, acceptedAt = 100) {
  const observations: { epoch: number; role: string; taskId: string; notes: number; requestBytes: number[] }[] = [];
  const driverFactory: DriverFactory = (task, context) => {
    const epoch = store.head().epochNumber, late = epoch >= acceptedAt;
    const observation = { epoch, role: task.role, taskId: task.id, notes: context.research!.notes.length, requestBytes: [] as number[] }; observations.push(observation);
    const call = (name: string, args: any) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
    const done = fauxAssistantMessage('{"submitted":true}');
    let driver;
    if (task.role === "orchestrator") {
      const feedback = context.feedback as any, route = context.research!.route!;
      const ref = context.research!.references.find(ref => ref.kind === "route" && ref.id === route.id)!;
      const priorSources = context.research!.notes[0]?.note.sourceRefs.filter(ref => ["claim", "evidence"].includes(ref.kind)).slice(0, 2) ?? [];
      if (epoch > 1) assert.ok(priorSources.length, "后继计划必须看到有来源的旧实验／具体缺口");
      const sources = [ref, ...priorSources];
      driver = scriptedResearchDriver([call("submit_plan", {
        plan: { ...(feedback.parentPlanId ? { parentPlanId: feedback.parentPlanId } : {}), inputVersion: task.inputVersion, reason: late ? "离线脚本现在允许提交完整解；仍须独立核验" : `正整数样本 ${epoch + 1} 只给有限观察，完整实根义务仍缺失`, nodes: [{ key: "solve", role: "solver", goal: late ? "提交原域全部根供独立审查" : `计算 (${epoch + 1})²−1；不将正整数样本提升为全部实根`, dependsOn: [], inputEvidenceIds: [], allowedTools: ["math_calculate"], expectedOutput: "带真实计算来源和明确缺口的公开产物" }] },
        diagnosis: { routeId: route.id, expectedRouteRevision: feedback.expectedRouteRevision, validityGeneration: feedback.validityGeneration, summary: `周期 ${epoch}：有限样本没有覆盖 all_solutions，依据旧公开产物改变实验输入`, gaps: ["all_solutions"], sourceRefs: sources, action: "repair", nextRoute: { problemId: task.problemId, branchId: task.branchId, goal: epoch + 1 >= acceptedAt ? "改为精确原目标求解" : "更换有界实验输入，保留原目标缺口", method: epoch + 1 >= acceptedAt ? "direct" : "experiment", parameters: { sample: epoch + 2, fixtureDelayedAnswerAt: acceptedAt }, assumptions: context.branch.assumptions, dependsOn: [], parentRouteId: route.id, obligation: "all_solutions", sourceRefs: sources, reason: `旧路线 ${route.id} 仍未覆盖全部实根，离线测试显式改变动作` } },
      }), done], "endurance-offline");
    } else if (task.role === "solver") {
      const request = late ? { operation: "solve", expression: context.problem.expression, variable: "x", domain: "real" } : { operation: "evaluate", expression: { kind: "operation", op: "add", args: [{ kind: "operation", op: "power", args: [{ kind: "integer", value: String(epoch + 1) }, { kind: "integer", value: "2" }] }, { kind: "integer", value: "-1" }] } };
      driver = scriptedResearchDriver([call("math_calculate", { problemId: task.problemId, branchId: task.branchId, request }), transcript => {
        const toolResult = (transcript.messages as any[]).filter(message => message.role === "toolResult").at(-1);
        const result = JSON.parse(toolResult.content.filter((block: any) => block.type === "text").map((block: any) => block.text).join("")); assert.ok(result.evidenceId);
        return call("submit_candidate", { statement: late ? "全部实根为 −1 和 1；晚期答案由离线脚本指定" : `有限观察：样本 x=${epoch + 1} 时计算原多项式，不能给出全部实根`, derivation: [late ? "实际 solve 结果仍须 Skeptic、Verifier 和确定性门禁独立检查" : `第 ${epoch} 个不同正整数样本的实际 worker 结果，all_solutions 未覆盖`], conditions: context.branch.assumptions, scope: "original_goal", kind: late ? "candidate" : "observation", evidenceIds: [result.evidenceId], dependsOn: [], values: late ? result.result.values : [] });
      }, done], "endurance-offline");
    } else {
      driver = scriptedResearchDriver([call("submit_review", { claimId: (context.feedback as any).claimId, verdict: late ? "accepted" : "inconclusive", checkedObligations: [], gaps: late ? [] : ["all_solutions：正整数有限样本不能覆盖原实数域全部解"], suggestions: late ? [] : ["改为原多项式的精确求解并逐根核验"], counterexampleEvidenceIds: [] }), done], "endurance-offline");
    }
    const stream = driver.streamFn; driver.streamFn = (model, input, options) => { observation.requestBytes.push(Buffer.byteLength(JSON.stringify(input))); return stream(model, input, options); };
    return driver;
  };
  return { driverFactory, observations };
}
