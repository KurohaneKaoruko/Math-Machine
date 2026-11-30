import { createProblem } from "../domain/problems.js";
import { parseRecord, type ProblemRevision } from "../domain/schemas.js";
import { digest, RunStore } from "../storage/store.js";

export function branchParameters(store: RunStore, problem: ProblemRevision, limit = 4) {
  const names = Object.keys(problem.parameters ?? {});
  if (!names.length || names.every(n => problem.parameterAssumptions?.[n])) return;
  if (names.some(n => problem.variables[n] || !/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(n)) || names.length > 8) throw new Error("Invalid parameter declarations");
  const total = 2 ** names.length, count = Math.min(total, limit);
  for (let index = 0; index < count; index++) {
    const parameterAssumptions = Object.fromEntries(names.map((n, i) => [n, index & (1 << i) ? "nonzero" as const : "zero" as const]));
    const conditions = names.map(n => `${n} ${parameterAssumptions[n] === "zero" ? "=" : "≠"} 0`);
    const revision = { ...createProblem({ ...problem, parameterAssumptions, assumptions: [...problem.assumptions, ...conditions] }, problem.runId, problem.mode, store.snapshot().problems.length + 1, problem.id), source: "model_interpretation" as const };
    const branch = parseRecord("Branch", { schemaVersion: 1, id: `branch-${digest({ problemId: revision.id, parameterAssumptions }).slice(0,40)}`, runId: problem.runId, problemId: revision.id, version: 1, assumptions: revision.assumptions, coverage: "pending", validityStatus: "current" });
    store.update("parameter_case_created", { problemId: revision.id, parameterAssumptions }, s => { s.problems.push(revision); s.branches.push(branch); });
  }
  store.update("parameter_case_coverage", { total, count }, s => {
    for (const b of s.branches) if (b.problemId === problem.id) b.validityStatus = "stale";
    s.parameterCoverage ??= []; s.parameterCoverage.push({ problemId: problem.id, total, scheduled: count, uncovered: total - count });
  });
}
