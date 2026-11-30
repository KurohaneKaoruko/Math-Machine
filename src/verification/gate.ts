import type { ProblemRevision } from "../domain/schemas.js";
import { cleanJson } from "../storage/store.js";
import type { DomainStore } from "../storage/domain-repository.js";
import { ResearchStore } from "../storage/research-store.js";
import { mathRegistry, type ToolScope } from "../tools/registry.js";
import { readGateInput, commitGateDecision } from "./gate-repository.js";

export function originalRequest(problem: ProblemRevision): Record<string, unknown> | undefined {
  const variables = Object.keys(problem.variables), variable = variables[0];
  if (problem.operation === "equation" && variable && variables.length === 1 && problem.variables[variable]!.kind !== "unspecified" && problem.expression) {
    if (Object.keys(problem.parameters ?? {}).some(n => !problem.parameterAssumptions?.[n])) return undefined;
    return { operation: "solve", variable, domain: problem.variables[variable]!.kind, expression: problem.expression, ...(problem.rhs ? { rhs: problem.rhs } : {}), ...(problem.parameterAssumptions ? { parameters: problem.parameterAssumptions } : {}) };
  }
  if (problem.operation === "identity" && problem.expression && problem.rhs) return { operation: "identity", expression: problem.expression, rhs: problem.rhs };
  if (["predicate", "construction"].includes(problem.operation) && variables.length === 1 && variable && problem.predicate) {
    const domain = problem.variables[variable]!;
    const values = domain.kind === "finite" ? domain.values?.map(value => {
      if (/^-?(0|[1-9][0-9]*)$/.test(value)) return { kind: "integer", value };
      throw new Error("Finite problem domains currently require exact integer strings");
    }) : undefined;
    if (!values && !problem.searchRange) return undefined;
    return { operation: "finite_check", variable, predicate: problem.predicate, premises: problem.premises ?? [], ...(values ? { values } : { range: problem.searchRange, domain: domain.kind }) };
  }
  return undefined;
}

/** 从不可变原问题生成检查输入，绝不使用候选自带的简化问题或自报证书。 */
export async function checkClaim(store: DomainStore, claimId: string, scope: ToolScope, options: { independentReview?: boolean; counterexampleOnly?: boolean } = {}) {
  if (store instanceof ResearchStore && options.independentReview === false) throw new Error("Continuous research cannot bypass independent role review");
  const input = readGateInput(store, claimId, scope), { claim, problem } = input;
  const gaps: string[] = [], checked: string[] = [], evidenceIds: string[] = [];
  if (options.counterexampleOnly) gaps.push("parallel_reviews_still_pending");
  if (input.rootProblem.assumptions.length || scope.assumptions.some(assumption => !input.originalProblem.assumptions.includes(assumption))) gaps.push("free_text_assumptions_require_explicit_machine_checking");
  let exact = false, conflict = false, empirical = false;
  const verifiedCounterexamples: any[] = [];
  if (claim.scope !== "original_goal" && problem === input.originalProblem) gaps.push("lemma_does_not_complete_original_goal");
  if (["conjecture", "open_question", "observation"].includes(claim.kind)) gaps.push("epistemic_category_not_original_goal_certificate");
  const reviews = input.reviews.map(value => value.review);
  if (options.independentReview !== false) {
    for (const role of ["skeptic", "verifier"]) {
      const r = input.reviews.find(value => value.author.role === role)?.review;
      if (!r || r.verdict !== "accepted" || r.gaps.length) gaps.push(`independent_${role}_incomplete`);
    }
  }
  const request = originalRequest(problem), registry = mathRegistry(store);
  const calculate = async (request: any) => {
    const result = await registry.execute("math_calculate", { problemId: scope.problemId, branchId: scope.branchId, request: cleanJson(request) }, scope) as any;
    evidenceIds.push(result.evidenceId); return result.result;
  };
  if (!request) gaps.push("unsupported_original_goal_certificate");
  else {
    const answer = input.answer;
    if (request.operation === "solve") {
      const roots = await calculate(request);
      const values = answer?.values ?? [];
      const validity = await calculate({ ...request, operation: "verify_solution", values });
      const valid = validity.valid.every((v: boolean) => v);
      checked.push("original_domain_and_unsimplified_expression");
      if (!valid) gaps.push("invalid_original_domain_witness");
      const count = new Set(validity.normalizedValues).size;
      if (["one", "exists", "construct"].includes(problem.goal.kind)) exact = valid && count > 0;
      else if (problem.goal.kind === "all") exact = valid && (roots.solutionKind === "finite" && answer.solutionKind !== "all_except" && count === roots.values.length || roots.solutionKind === "all_except" && answer.solutionKind === "all_except");
      else if (problem.goal.kind === "unique") exact = valid && count === 1 && roots.solutionKind === "finite" && roots.values.length === 1;
      if (exact) checked.push(...problem.goal.obligations);
      else gaps.push("original_goal_existence_or_completeness_unmet");
      for (const review of reviews) {
        const witnesses = input.reviews.find(value => value.review.id === review.id)!.witnesses;
        if (!witnesses.length) continue;
        const check = await calculate({ ...request, operation: "verify_solution", values: witnesses });
        // 额外合法根只反驳“全部解／唯一性”候选，不把错误候选混同于原方程无解。
        if (["all", "unique"].includes(problem.goal.kind)) for (let i = 0; i < check.valid.length; i++) if (check.valid[i] && !validity.normalizedValues.includes(check.normalizedValues[i])) { conflict = true; verifiedCounterexamples.push(witnesses[i]); }
      }
    } else if (request.operation === "identity") {
      const result = await calculate(request);
      exact = result.equal === true && result.complete === true && problem.goal.kind === "prove";
      if (exact) checked.push(...problem.goal.obligations); else gaps.push("identity_scope_or_exclusions_incomplete");
    } else if (request.operation === "finite_check") {
      const result = await calculate(request), domain = Object.values(problem.variables)[0]!;
      empirical = result.checked > 0 && claim.kind === "observation";
      if (empirical) checked.push("explicit_finite_experiment_only");
      const witness = async (values: any[]) => calculate({ ...request, range: undefined, values });
      if (problem.goal.kind === "prove") exact = domain.kind === "finite" && result.counterexamples.length === 0;
      if (["one", "exists", "construct"].includes(problem.goal.kind)) {
        const values = answer?.values ?? [];
        if (values.length && values.every((v: any) => domain.kind !== "integer" || v.kind === "integer")) {
          const checks = await witness(values); exact = checks.witnesses.length === values.length && checks.skipped.length === 0;
          if (domain.kind === "finite") exact &&= values.every((v: any) => v.kind === "integer" && domain.values!.includes(v.value));
        }
      }
      if (problem.goal.kind === "unique") exact = domain.kind === "finite" && result.witnesses.length === 1 && (answer?.values ?? []).length === 1 && JSON.stringify(result.witnesses[0]) === JSON.stringify(answer.values[0]);
      if (problem.goal.kind === "disprove") {
        const values = answer?.values ?? [];
        const inDomain = values.every((v: any) => domain.kind === "finite" ? v.kind === "integer" && domain.values!.includes(v.value) : domain.kind !== "integer" || v.kind === "integer");
        if (values.length && inDomain) {
          const checks = await witness(values);
          exact = checks.counterexamples.length === values.length && checks.skipped.length === 0;
          if (exact) verifiedCounterexamples.push(...checks.counterexamples);
        }
      }
      if (["prove", "explore"].includes(problem.goal.kind) && result.counterexamples.length) {
        const checks = await witness(result.counterexamples);
        if (checks.counterexamples.length) { conflict = true; verifiedCounterexamples.push(...checks.counterexamples); }
      }
      // Skeptic 的反例同样重算，只有满足原域与原前提时才可反驳原命题。
      for (const review of reviews) {
        const values = input.reviews.find(value => value.review.id === review.id)!.witnesses.filter((v: any) => domain.kind === "finite" ? v.kind === "integer" && domain.values!.includes(v.value) : domain.kind === "integer" ? v.kind === "integer" : true);
        if (values.length) {
          const checks = await witness(values);
          if (checks.counterexamples.length && ["prove", "explore"].includes(problem.goal.kind)) { conflict = true; verifiedCounterexamples.push(...checks.counterexamples); }
        }
      }
      if (exact) checked.push(...problem.goal.obligations); else gaps.push(domain.kind === "finite" ? "finite_goal_unmet" : "finite_samples_do_not_cover_infinite_domain");
    }
  }
  if (conflict) gaps.push("independently_checked_counterexample_to_candidate");
  if (!input.dependenciesEstablished) gaps.push("unestablished_dependency");
  const accepted = exact && gaps.length === 0 && !conflict;
  const originalNegation = request?.operation === "finite_check" && ["prove", "explore", "disprove"].includes(problem.goal.kind);
  const applied = commitGateDecision(store, input, { accepted, conflict, exact, empirical, gaps, checked, evidenceIds, counterexamples: verifiedCounterexamples, originalNegation }, scope, options.counterexampleOnly);
  return { accepted: accepted && applied, conflict, gaps, evidenceIds, refuted: verifiedCounterexamples.length > 0, originalRefuted: applied && originalNegation && input.originalScope && verifiedCounterexamples.length > 0, applied };
}
