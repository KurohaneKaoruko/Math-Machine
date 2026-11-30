import { cleanJson, digest } from "../storage/store.js";
import type { CandidateSubmission } from "../agents/roles.js";
import type { DomainReader } from "../storage/domain-repository.js";

export const evidenceFingerprint = (evidence: any) => digest({ runId: evidence.runId, problemId: evidence.problemId, problemVersion: evidence.coverage.problemVersion, branchId: evidence.branchId, tool: evidence.tool, toolVersion: evidence.toolVersion, parameters: evidence.parameters, result: evidence.result });
/** 只识别可观察的结构重复，不声称证明任意两段数学文字等价。 */
export function candidateFingerprint(repository: DomainReader, problem: any, branch: any, payload: CandidateSubmission) {
  const lemma = payload.lemmaGoal;
  return digest(cleanJson({ problemId: problem.id, problemVersion: problem.version, branchId: branch.id,
    scope: payload.scope, conditions: [...payload.conditions].sort(),
    target: lemma ? { operation: lemma.operation, expression: lemma.expression, rhs: lemma.rhs, predicate: lemma.predicate, goalKind: lemma.goal.kind } : { operation: problem.operation, goalKind: problem.goal.kind },
    values: (payload.values ?? []).map(value => digest(value)).sort(), solutionKind: payload.solutionKind ?? "finite",
    evidence: payload.evidenceIds.map(id => evidenceFingerprint(repository.get("evidence", id)!.data)).sort(),
    dependencies: payload.dependsOn.map(id => repository.readMetadata("candidateKeys", id)?.fingerprint ?? digest(repository.get("claim", id)!.data)).sort(),
  }));
}
