import { randomUUID } from "node:crypto";
import { parseRecord, type Domain, type ProblemRevision } from "./schemas.js";
import type { ProblemInput } from "../workflow/solve.js";
import { RunStore, digest } from "../storage/store.js";

export const GOAL_OBLIGATIONS: Record<ProblemRevision["goal"]["kind"], string[]> = {
  one: ["original_domain", "valid_witness"], all: ["original_domain", "original_exclusions", "all_solutions"],
  exists: ["original_domain", "existence_witness"], unique: ["original_domain", "existence_witness", "no_other_witness"],
  prove: ["original_assumptions", "full_quantified_proposition"], disprove: ["original_domain", "original_premises", "valid_negation_witness"],
  construct: ["original_domain", "valid_construction"], explore: ["explicit_experiment_scope", "uncovered_domain_and_next_steps"],
};

export function createProblem(input: ProblemInput, runId: string, mode: "solve" | "research" = "solve", version = 1, parentId?: string) {
  const ambiguities = [...input.ambiguities];
  for (const [variable, domain] of Object.entries(input.variables)) {
    if (domain.kind === "unspecified") ambiguities.push(`domain:${variable}`);
    if (domain.kind === "finite" && !domain.values) throw new Error("Finite variable domain requires explicit values");
  }
  for (const q of input.quantifiers) {
    if (!input.variables[q.variable] || digest(input.variables[q.variable]) !== digest(q.domain)) throw new Error("Quantifier domain must match the declared variable domain");
  }
  return parseRecord("ProblemRevision", {
    ...input, schemaVersion: 1, id: `${runId}-problem-${randomUUID()}`, runId, version, ...(parentId ? { parentId } : {}),
    source: parentId ? "clarification" : "user", mode,
    ambiguities: [...new Set(ambiguities)], goal: { ...input.goal, obligations: [...new Set([...GOAL_OBLIGATIONS[input.goal.kind], ...input.goal.obligations])] },
  });
}

export function appendInterpretation(store: RunStore, parentId: string, domains: Record<string, Domain>, source: "clarification" | "model_interpretation" = "clarification", assumptions: string[] = []) {
  const state = store.snapshot(), parent = state.problems.find((p: ProblemRevision) => p.id === parentId) as ProblemRevision | undefined;
  if (!parent) throw new Error("Missing parent problem revision");
  for (const [variable, domain] of Object.entries(domains)) {
    if (!parent.variables[variable] || domain.kind === "unspecified") throw new Error("Invalid clarification variable/domain");
  }
  const variables = { ...parent.variables, ...domains };
  const input = { ...parent, variables, quantifiers: parent.quantifiers.map(q => ({ ...q, domain: variables[q.variable]! })),
    ambiguities: parent.ambiguities.filter(a => !a.startsWith("domain:") || !domains[a.slice(7)]), assumptions: [...parent.assumptions, ...assumptions] };
  const revision = { ...createProblem(input, state.runId, parent.mode, Math.max(...state.problems.map((p: any) => p.version)) + 1, parentId), source };
  store.update("problem_interpretation_created", { parentId, problemId: revision.id, source, domains }, s => { s.problems.push(revision); });
  return revision;
}
