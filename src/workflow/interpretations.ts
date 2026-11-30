import { parseRecord, type Domain, type ProblemRevision } from "../domain/schemas.js";
import { appendInterpretation } from "../domain/problems.js";
import { RunStore, digest } from "../storage/store.js";

export function branchInterpretations(store: RunStore, problem: ProblemRevision, maxBranches = 4, choices: Record<string, Domain[]> = {}) {
  if (!Number.isSafeInteger(maxBranches) || maxBranches < 1 || maxBranches > 64) throw new Error("Invalid interpretation branch limit");
  const variables = Object.entries(problem.variables).filter(([, d]) => d.kind === "unspecified").map(([v]) => v);
  if (problem.ambiguities.some(a => !a.startsWith("domain:"))) {
    store.update("interpretation_uncovered", { ambiguities: problem.ambiguities }, s => {
      for (const b of s.branches) if (b.problemId === problem.id) b.coverage = "uncovered";
      s.interpretationCoverage = { scheduled: 0, uncovered: 1, reason: "non_enumerable_ambiguity_requires_input", questions: problem.ambiguities };
    }); return;
  }
  const options = variables.map(v => choices[v] ?? [{ kind: "real" as const }, { kind: "complex" as const }]);
  if (options.some(ds => !ds.length || ds.length > 16 || ds.some(d => d.kind === "unspecified"))) throw new Error("Invalid domain interpretation choices");
  const total = options.reduce((n, ds) => n * ds.length, 1);
  if (!Number.isSafeInteger(total)) throw new Error("Interpretation space is too large to audit");
  const combinations: Record<string, Domain>[] = [];
  const visit = (i: number, domains: Record<string, Domain>) => {
    if (combinations.length >= maxBranches) return;
    if (i === variables.length) { combinations.push({ ...domains }); return; }
    for (const domain of options[i]!) { domains[variables[i]!] = domain; visit(i + 1, domains); if (combinations.length >= maxBranches) break; }
  };
  visit(0, {});
  for (const domains of combinations) {
    const assumptions = Object.entries(domains).map(([v, d]) => `${v} 的解释域为 ${JSON.stringify(d)}`);
    const revision = appendInterpretation(store, problem.id, domains, "model_interpretation", assumptions);
    const branch = parseRecord("Branch", { schemaVersion: 1, id: `branch-${digest({ problemId: revision.id, domains }).slice(0,40)}`, runId: problem.runId, problemId: revision.id, version: 1, assumptions: revision.assumptions, coverage: "pending", validityStatus: "current" });
    store.update("interpretation_branch_created", { branchId: branch.id, problemId: revision.id, domains }, s => { s.branches.push(branch); });
  }
  store.update("interpretation_coverage", { total, scheduled: combinations.length, uncovered: total - combinations.length }, s => {
    for (const b of s.branches) if (b.problemId === problem.id) b.validityStatus = "stale";
    s.interpretationCoverage = { total, scheduled: combinations.length, uncovered: total - combinations.length, domains: Object.fromEntries(variables.map((v, i) => [v, options[i]])), reason: total > combinations.length ? "interpretation_branch_limit" : "explicit_conditional_coverage" };
  });
}
