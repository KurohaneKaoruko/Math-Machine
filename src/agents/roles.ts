import type { AgentTool } from "@earendil-works/pi-agent-core";
import { arr, bool, compile, obj, oneOf, opt, str, int, type Static } from "@earendil-works/pi-schema";
import { ExpressionSchema, PredicateSchema, RoleSchema, type Branch, type ClaimRevision, type Evidence, type ProblemRevision, type Review, type Role, type Task } from "../domain/schemas.js";
import { executeRole, type Driver, type RoleOptions, type PiRoleSession } from "./runner.js";
import type { AgendaItem, PublicReference, PublicResearchNote, ResearchRoute } from "../domain/research.js";

const refs = () => arr(str({ minLength: 1 }), { maxItems: 64, uniqueItems: true });
const texts = () => arr(str({ minLength: 1, maxLength: 20000 }), { maxItems: 64 });
export const PlanSubmissionSchema = obj({ parentPlanId: opt(str({ minLength: 1 })), inputVersion: opt(int({ minimum: 1 })), reason: str({ minLength: 1 }), nodes: arr(obj({
  key: str({ pattern: "^[A-Za-z][A-Za-z0-9_-]{0,47}$" }), role: RoleSchema, goal: str({ minLength: 1 }),
  dependsOn: refs(), inputEvidenceIds: refs(), allowedTools: refs(), expectedOutput: str({ minLength: 1 }),
  targetClaimId: opt(str({ minLength: 1 })),
}), { minItems: 1, maxItems: 32 }) });
export const CandidateSubmissionSchema = obj({
  revisionOf: opt(str({ minLength: 1, maxLength: 128 })),
  lemmaGoal: opt(obj({ operation: oneOf(["equation", "identity", "predicate", "construction"]), expression: opt(ExpressionSchema), rhs: opt(ExpressionSchema), predicate: opt(PredicateSchema), goal: obj({ kind: oneOf(["one", "all", "exists", "unique", "prove", "disprove", "construct"]), statement: str({ minLength: 1 }) }) })),
  statement: str({ minLength: 1 }), derivation: texts(), conditions: texts(), scope: oneOf(["original_goal", "lemma"]),
  kind: oneOf(["candidate", "observation", "conjecture", "open_question"]), evidenceIds: refs(), dependsOn: refs(),
  values: opt(arr(ExpressionSchema, { maxItems: 1000 })),
  solutionKind: opt(oneOf(["finite", "all_except"])),
  research: opt(obj({ equivalentRewrites: texts(), boundaryExploration: texts(), auxiliaryConjectures: texts(), experiments: texts(), failedRoutes: texts(), nextSteps: texts() })),
});
export const ReviewSubmissionSchema = obj({
  claimId: str({ minLength: 1 }), verdict: oneOf(["accepted", "rejected", "inconclusive"]),
  checkedObligations: texts(), gaps: texts(), suggestions: texts(), counterexampleEvidenceIds: refs(),
  counterexamples: opt(arr(ExpressionSchema, { maxItems: 32 })),
});
export type PlanSubmission = Static<typeof PlanSubmissionSchema>;
export type CandidateSubmission = Static<typeof CandidateSubmissionSchema>;
export type ReviewSubmission = Static<typeof ReviewSubmissionSchema>;

export const ROLE_PROMPTS: Record<Role, string> = {
  orchestrator: "你是数学研究的 Orchestrator/Planner。依据不可变原问题、工具能力与审查反馈规划有界任务 DAG。通过 submit_plan 提交计划，不代替 Solver 推导，不自授验证等级。依赖、假设、失败路线和停止原因必须明确。",
  solver: "你是 Solver。只在本分支原问题和假设内推导，通过 math_calculate 获得真实计算证据，再用 submit_candidate 提交公开推导、答案和真实 evidenceId。不编造证据，不把数值样本当作一般证明，不声称形式化成功。research 模式分别提交 observation、conjecture、open_question；在 research 字段记录等价改写、边界探索、辅助猜想、实验、失败路线与后续方向。",
  skeptic: "你是独立 Skeptic。重新读原问题，寻找反例、遗漏条件、奇点、参数退化和量词缺口。反例必须在原定义域且满足前提。用 submit_review 提交可操作的反馈；未找到反例不等于证明。",
  verifier: "你是独立 Verifier。以原问题而非候选的简化版本核对验证义务，必要时独立计算。全部解、唯一性和原域排除分别检查。用 submit_review 提交覆盖与缺口。模型批准不替代宿主证书检查；没有真实证明内核不得声称 formal。",
};

export interface PublicContext {
  problem: ProblemRevision; branch: Branch; task: Task;
  claims: ClaimRevision[]; evidence: Evidence[]; reviews: Review[];
  feedback?: unknown; capabilities?: unknown;
  lemmaGoals?: Record<string, unknown>;
  research?: { originalProblem: ProblemRevision; references: PublicReference[]; dependencyTasks: Task[];
    notes: { note: PublicResearchNote; current: boolean }[]; agenda: AgendaItem[]; route?: ResearchRoute };
}

/** 白名单投影，不接受或传播 Solver transcript、私有 thinking 或其它分支数据。 */
export function projectContext(context: PublicContext) {
  const { problem, branch, task } = context;
  if (task.problemId !== problem.id || branch.problemId !== problem.id || task.branchId !== branch.id) throw new Error("Role context scope mismatch");
  const same = (record: { runId: string; problemId: string; branchId: string }) => record.runId === task.runId && record.problemId === problem.id && record.branchId === branch.id;
  return {
    problem, branch, task,
    claims: context.claims.filter(c => same(c) && c.validityStatus === "current"),
    evidence: context.evidence.filter(e => same(e) && e.validityStatus === "current"),
    reviews: context.reviews.filter(same), feedback: context.feedback ?? null, capabilities: context.capabilities ?? [],
    lemmaGoals: Object.fromEntries(Object.entries(context.lemmaGoals ?? {}).filter(([id]) => context.claims.some(c => c.id === id && same(c) && c.validityStatus === "current"))),
    ...(context.research ? { research: context.research } : {}),
  };
}

const submissionFor: Record<Role, { name: string; schema: object }> = {
  orchestrator: { name: "submit_plan", schema: PlanSubmissionSchema }, solver: { name: "submit_candidate", schema: CandidateSubmissionSchema },
  skeptic: { name: "submit_review", schema: ReviewSubmissionSchema }, verifier: { name: "submit_review", schema: ReviewSubmissionSchema },
};

export async function runRoleTask(options: {
  context: PublicContext; driver: Driver; tools?: AgentTool<any>[]; signal?: AbortSignal;
  submit: (payload: any) => unknown | Promise<unknown>;
  onEvent?: RoleOptions["onEvent"]; beforeRequest?: RoleOptions["beforeRequest"];
  maxTurns?: number; maxOutputRepairs?: number;
  cleanupTimeoutMs?: number;
  session?: PiRoleSession;
  planSchema?: object;
}) {
  const task = options.context.task, role = task.role, original = submissionFor[role];
  if (options.planSchema && role !== "orchestrator") throw new Error("Only Planner may use a research plan schema");
  const definition = { ...original, schema: options.planSchema ?? original.schema };
  let submitted = false;
  const submission: AgentTool<any> = {
    name: definition.name, label: definition.name, description: "提交结构化公开产物；无权限设置最终可信状态。成功后仅输出 {\"submitted\":true}。",
    parameters: definition.schema,
    execute: async (_id, payload) => {
      if (!compile(definition.schema).check(payload)) throw new Error("Invalid role submission");
      const result = await options.submit(payload); submitted = true;
      return { content: [{ type: "text", text: JSON.stringify(result ?? { submitted: true }) }], details: result };
    },
  };
  const tools = options.tools ?? [];
  if (tools.some(t => t.name.startsWith("submit_"))) throw new Error("Role cannot acquire another role's submission tool");
  const result = await executeRole({
    role, taskId: task.id, systemPrompt: ROLE_PROMPTS[role] + (options.planSchema ? "\n持续研究须提交带当前路线版本和公开来源的诊断；停滞后引用具体失败和剩余义务，改变结构化方法或输入，不用重写标题冒充换路。冷却只针对路线，不代表原问题完成。" : "") + "\n使用提交工具完成任务；最后仅输出完整 JSON {\"submitted\":true}。",
    context: projectContext(options.context), driver: options.driver, tools: [...tools, submission], signal: options.signal,
    outputSchema: obj({ submitted: bool() }), maxTurns: options.maxTurns, maxOutputRepairs: options.maxOutputRepairs,
    cleanupTimeoutMs: options.cleanupTimeoutMs,
    onEvent: options.onEvent, beforeRequest: options.beforeRequest, session: options.session,
  });
  if (!submitted || !(result.output as any).submitted) throw new Error("Agent ended without a validated domain submission");
  return result;
}
