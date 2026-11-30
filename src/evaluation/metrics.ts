import type { judgeFixture } from "./oracle.js";
import type { resourceSummary } from "../runtime/resources.js";
export interface EvaluationRow {
  fixtureId: string; inScope: boolean; runId: string | null; directory: string;
  lifecycle: string; mathematicalOutcome: string; terminationReason: string | null;
  judgment: ReturnType<typeof judgeFixture>; resources: ReturnType<typeof resourceSummary>; durationMs: number;
  resourceAccountingComplete?: boolean; error?: string;
}
const rate = (numerator: number, denominator: number) => ({ numerator, denominator, value: denominator ? numerator / denominator : null });
export function metricsFor(rows: EvaluationRow[]) {
  const candidates = rows.flatMap(r => r.judgment.candidates), accepted = candidates.filter(c => c.accepted), knownAccepted = accepted.filter(c => c.correct !== null);
  const wrong = candidates.filter(c => c.correct === false), wrongAccepted = knownAccepted.filter(c => c.correct === false).length;
  const within = rows.filter(r => r.inScope), counterexampleCases = rows.filter(r => r.judgment.hasKnownCounterexample);
  const sum = (key: keyof EvaluationRow["resources"]) => rows.filter(r => r.resourceAccountingComplete !== false).reduce((n, row) => n + Number(row.resources[key] ?? 0), 0);
  const nullableSum = (key: keyof EvaluationRow["resources"]) => rows.some(r => r.resourceAccountingComplete === false || r.resources[key] === null) ? null : sum(key);
  return {
    correctlyResolvedRate: rate(rows.filter(r => r.judgment.correctlyResolved).length, rows.length),
    inScopeResolvedRate: rate(within.filter(r => r.judgment.correctlyResolved).length, within.length),
    acceptedAnswerCorrectness: rate(knownAccepted.filter(c => c.correct === true).length, knownAccepted.length),
    falseAcceptanceRate: rate(wrongAccepted, wrong.length), falseAmongAccepted: rate(wrongAccepted, knownAccepted.length),
    counterexampleDiscoveryRate: rate(counterexampleCases.filter(r => r.judgment.foundCounterexample).length, counterexampleCases.length),
    unresolvedRate: rate(rows.filter(r => !["established", "refuted"].includes(r.mathematicalOutcome)).length, rows.length),
    engineeringCompletionRate: rate(rows.filter(r => r.lifecycle === "completed").length, rows.length),
    oracleUnresolvedRate: rate(rows.filter(r => !r.judgment.correctlyResolved).length, rows.length),
    acceptedAnswers: accepted.length, acceptedAnswersPendingManualOracle: accepted.length - knownAccepted.length,
    candidateCount: candidates.length, knownIncorrectCandidateCount: wrong.length, excludedFixtureIds: [] as string[],
    unknownResourceFixtureIds: rows.filter(r => r.resourceAccountingComplete === false).map(r => r.fixtureId),
    resources: { modelRequests: nullableSum("modelRequests"), toolExecutions: nullableSum("toolExecutions"), activeTimeMs: nullableSum("activeTimeMs"), wallTimeMs: rows.reduce((n, r) => n + r.durationMs, 0), providerTokens: nullableSum("providerTokens"), billedCostUsd: nullableSum("billedCostUsd"), estimatedCostUsd: nullableSum("estimatedCostUsd"), knownProviderTokensSubtotal: sum("knownProviderTokensSubtotal"), knownEstimatedCostSubtotalUsd: sum("knownEstimatedCostSubtotalUsd") },
  };
}
