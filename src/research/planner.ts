import { arr, compile, int, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { PlanSubmissionSchema } from "../agents/roles.js";
import { PublicReferenceSchema, type ResearchRoute } from "../domain/research.js";
import type { Task } from "../domain/schemas.js";
import { domainMetadataId } from "../storage/domain-keys.js";
import { researchDomainUnit } from "../storage/domain-repository.js";
import { ResearchStore } from "../storage/research-store.js";
import { digest } from "../storage/store.js";
import { submitPlanToRepository } from "../workflow/plans.js";
import { RouteProposalSchema, proposeRouteInTransaction } from "./agenda.js";
import { bindResearchTask, requireResearchTask } from "./task-identity.js";

export const ResearchPlanSubmissionSchema = obj({
  plan: opt(PlanSubmissionSchema),
  diagnosis: obj({ routeId: str({ minLength: 1, maxLength: 128 }), expectedRouteRevision: int({ minimum: 1 }), validityGeneration: int({ minimum: 0 }),
    summary: str({ minLength: 1, maxLength: 20000 }), gaps: arr(str({ minLength: 1, maxLength: 20000 }), { maxItems: 32, uniqueItems: true }),
    sourceRefs: arr(PublicReferenceSchema, { maxItems: 32 }), action: oneOf(["continue", "repair", "cases", "lemma", "rewrite", "counterexample", "experiment", "cool"]),
    nextRoute: opt(RouteProposalSchema),
  }),
});
export type ResearchPlanSubmission = Static<typeof ResearchPlanSubmissionSchema>;
/** 诊断、路线建议和受权限约束的 DAG 同一事务提交；Planner 不获得费用或数学接受权。 */
export function submitResearchPlan(store: ResearchStore, planner: Task, payload: ResearchPlanSubmission) {
  if (planner.role !== "orchestrator" || !compile(ResearchPlanSubmissionSchema).check(payload)) throw new Error("Invalid research plan submission/role permission");
  return store.transact("research_plan_submitted", { plannerId: planner.id, payload }, tx => {
    const identity = requireResearchTask(tx, planner, payload.diagnosis.validityGeneration), diagnosis = payload.diagnosis;
    const refreshOnly = !!tx.get("scope_status", `refresh-${identity.binding.epochId}`);
    const saved = tx.get<ResearchRoute>("route", diagnosis.routeId), route = saved?.data;
    if (!route || saved!.revision !== diagnosis.expectedRouteRevision || identity.binding.routeId !== route.id || route.problemId !== planner.problemId || route.branchId !== planner.branchId) throw new Error("Stale research route diagnosis version/scope");
    let failureSource = false;
    const knownGaps = new Set<string>(identity.problem.goal.obligations);
    for (const ref of diagnosis.sourceRefs) {
      const record = tx.get(ref.kind, ref.id), data = record?.data;
      if (!record || ref.version !== record.revision || ref.sha256 !== record.sha256 || ref.validityGeneration !== tx.head.validityGeneration || data.runId !== planner.runId || data.problemId !== planner.problemId || data.branchId !== planner.branchId) throw new Error("Stale or cross-scope research diagnosis source");
      if (ref.kind === "attempt" && (["failed", "timed_out", "cancelled"].includes(data.executionStatus) || ["length", "pending", "error", "aborted"].includes(data.output?.stopReason)) || ref.kind === "review" && (data.verdict !== "accepted" || data.gaps?.length) || ref.kind === "claim" && data.coverage.missingObligations.length || ref.kind === "route" && data.stagnantRounds > 0 || ref.kind === "note" && ["failure", "gap"].includes(data.category)) failureSource = true;
      for (const gap of [...(data.coverage?.missingObligations ?? []), ...(data.gaps ?? [])]) knownGaps.add(gap);
    }
    if (diagnosis.gaps.some(gap => !knownGaps.has(gap))) throw new Error("Research diagnosis must name a concrete original or source-linked gap");
    if (route.stagnantRounds > 0 && (!failureSource || !diagnosis.gaps.length || diagnosis.action === "continue")) throw new Error("Stagnant research route requires source-linked failure diagnosis and a different action");
    const changingMethod = ["repair", "cases", "lemma", "rewrite", "counterexample", "experiment"].includes(diagnosis.action);
    if (changingMethod && !diagnosis.nextRoute || diagnosis.action === "cool" && (payload.plan || diagnosis.nextRoute) || diagnosis.action !== "cool" && !payload.plan && !refreshOnly) throw new Error("Research diagnosis action requires a matching plan or route proposal");
    if (refreshOnly && (payload.plan || diagnosis.action !== "cool" && !diagnosis.nextRoute)) throw new Error("Agenda refresh only proposes new source-linked routes; it cannot replay the cooled Solver DAG");
    if (diagnosis.nextRoute && (diagnosis.nextRoute.problemId !== planner.problemId || diagnosis.nextRoute.branchId !== planner.branchId || diagnosis.nextRoute.parentRouteId !== route.id || diagnosis.action !== "repair" && diagnosis.nextRoute.method !== diagnosis.action)) throw new Error("Research next route must change the declared method within the same semantic scope");
    if (diagnosis.nextRoute && !diagnosis.sourceRefs.every(ref => diagnosis.nextRoute!.sourceRefs.some(source => digest(source) === digest(ref)))) throw new Error("Research next route must retain its diagnosis sources");
    const next = diagnosis.nextRoute ? proposeRouteInTransaction(tx, diagnosis.nextRoute) : null;
    const plan = payload.plan ? researchDomainUnit(tx, repository => submitPlanToRepository(repository, planner, payload.plan!)) : null;
    if (plan) {
      const savedPlan = tx.get("plan", plan.id)!.data;
      for (let i = 0; i < savedPlan.taskIds.length; i++) bindResearchTask(tx, tx.get<Task>("task", savedPlan.taskIds[i])!.data, { epochId: identity.binding.epochId, routeId: identity.binding.routeId, planRevision: plan.id, nodeKey: payload.plan!.nodes[i]!.key });
      const epoch = tx.get("epoch", identity.binding.epochId)!;
      tx.put("epoch", epoch.id, { ...epoch.data, phase: "executing", planId: plan.id }, epoch.revision);
    }
    const id = domainMetadataId("routeDiagnosis", planner.id);
    tx.put("scope_status", id, { runId: planner.runId, problemId: planner.problemId, branchId: planner.branchId, epochId: identity.binding.epochId, authorTaskId: planner.id, planId: plan?.id ?? null, ...diagnosis, nextRouteId: next?.route.id ?? null }, 0);
    return { id: plan?.id ?? null, diagnosisId: id, nextRouteId: next?.route.id ?? null };
  }, { actionKey: `research-plan:${digest({ taskId: planner.id, payload })}` }).result;
}
