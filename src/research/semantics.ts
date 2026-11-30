import type { Domain, ProblemRevision } from "../domain/schemas.js";
import { parseRecord } from "../domain/schemas.js";
import { ResearchStore } from "../storage/research-store.js";
import { digest } from "../storage/store.js";

export const SEMANTIC_COVERAGE_ID = "required-semantic-coverage";
export interface SemanticLeaf { problemId: string; branchId: string; problemDigest: string; assumptions: string[] }
export interface SemanticCoverage {
  runId: string; rootProblemId: string; rootDigest: string; configurationDigest: string;
  total: number; uncovered: number; questions: string[]; leaves: SemanticLeaf[];
}
/** 只由原问题和可信配置枚举必要解释／零参数情形；方法路线无权减少这些覆盖项。 */
export function prepareResearchSemantics(store: ResearchStore): SemanticCoverage {
  const head = store.head(), root = store.get<ProblemRevision>("problem", head.rootProblemId);
  if (!root || root.data.runId !== head.runId || root.data.parentId) throw new Error("Invalid immutable research root problem");
  const existing = store.get<SemanticCoverage>("scope_status", SEMANTIC_COVERAGE_ID)?.data;
  if (existing) {
    if (existing.rootProblemId !== root.id || existing.rootDigest !== root.sha256 || existing.configurationDigest !== head.configurationDigest) throw new Error("Research semantic coverage identity mismatch");
    return existing;
  }
  const config = store.get("configuration", "configuration")?.data.config ?? {}, limit = config.maxBranches ?? 4;
  const variables = Object.entries(root.data.variables).filter(([, domain]) => domain.kind === "unspecified").map(([name]) => name);
  const parameters = Object.keys(root.data.parameters ?? {}).filter(name => !root.data.parameterAssumptions?.[name]);
  const questions = root.data.ambiguities.filter(question => !question.startsWith("domain:"));
  const options: Domain[][] = variables.map(name => config.interpretations?.[name] ?? [{ kind: "real" }, { kind: "complex" }]);
  if (options.some(domains => !domains.length || domains.length > 16 || domains.some(domain => domain.kind === "unspecified"))) throw new Error("Invalid semantic domain choices");
  const total = options.reduce((count, domains) => count * domains.length, 2 ** parameters.length);
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(limit) || limit < 1 || limit > 64) throw new Error("Research semantic coverage capacity exceeded");
  const leaves: SemanticLeaf[] = [];
  for (let ordinal = 0; ordinal < Math.min(total, limit) && !questions.length; ordinal++) {
    let index = ordinal; const assignments: Record<string, Domain> = {};
    for (let i = options.length - 1; i >= 0; i--) { assignments[variables[i]!] = options[i]![index % options[i]!.length]!; index = Math.floor(index / options[i]!.length); }
    const parameterAssumptions = { ...root.data.parameterAssumptions };
    for (let i = 0; i < parameters.length; i++) parameterAssumptions[parameters[i]!] = index & (1 << i) ? "nonzero" : "zero";
    const changes = variables.length > 0 || parameters.length > 0;
    const assumptions = [...root.data.assumptions, ...variables.map(name => `${name} 的解释域为 ${JSON.stringify(assignments[name])}`), ...parameters.map(name => `${name} ${parameterAssumptions[name] === "zero" ? "=" : "≠"} 0`)];
    const variablesMap = { ...root.data.variables, ...assignments };
    const id = changes ? `problem-${digest({ root: root.sha256, assignments, parameterAssumptions })}` : root.id;
    const problem = changes ? parseRecord("ProblemRevision", { ...root.data, id, parentId: root.id, version: root.data.version + 1, source: "model_interpretation", variables: variablesMap,
      quantifiers: root.data.quantifiers.map(q => ({ ...q, domain: variablesMap[q.variable] })), assumptions, ambiguities: [], ...(parameters.length ? { parameterAssumptions } : {}) }) : root.data;
    const candidates = store.list({ kind: "branch", problemId: id, limit: 64 }).filter(record => record.data.validityStatus === "current" && digest(record.data.assumptions) === digest(assumptions));
    const branchId = candidates[0]?.id ?? `branch-${digest({ problemId: id, assumptions })}`;
    if (!store.get("problem", id) || !store.get("branch", branchId)) store.transact("research_semantic_leaf_created", { ordinal, problemId: id, branchId }, tx => {
      if (!tx.get("problem", id)) tx.put("problem", id, problem, 0);
      if (!tx.get("branch", branchId)) tx.put("branch", branchId, parseRecord("Branch", { schemaVersion: 1, id: branchId, runId: head.runId, problemId: id, version: 1, assumptions, coverage: "pending", validityStatus: "current" }), 0);
    });
    leaves.push({ problemId: id, branchId, problemDigest: digest(problem), assumptions });
  }
  const coverage: SemanticCoverage = { runId: head.runId, rootProblemId: root.id, rootDigest: root.sha256, configurationDigest: head.configurationDigest, total, uncovered: total - leaves.length, questions, leaves };
  store.transact("research_semantic_coverage_committed", { total, uncovered: coverage.uncovered }, tx => tx.put("scope_status", SEMANTIC_COVERAGE_ID, coverage, 0));
  return coverage;
}
