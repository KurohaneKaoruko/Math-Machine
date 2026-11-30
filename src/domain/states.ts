import type { ExecutionAttempt, Task } from "./schemas.js";

const executionTransitions: Record<string, string[]> = {
  pending: ["blocked", "running", "cancelled"], blocked: ["pending", "cancelled"], running: ["succeeded", "failed", "timed_out", "cancelled", "unknown"],
  succeeded: [], failed: [], timed_out: [], cancelled: [], unknown: [],
};
export function transitionExecution(record: Pick<Task | ExecutionAttempt, "executionStatus">, next: Task["executionStatus"]) {
  if (record.executionStatus === next) return;
  if (!executionTransitions[record.executionStatus]?.includes(next)) throw new Error(`Invalid execution transition ${record.executionStatus} -> ${next}; new attempts require new identities`);
  record.executionStatus = next;
}

/** 分离的状态不是可互相代换的成功别名；接受集合只能引用当前、完整的已建立结论。 */
export function assertEpistemicState(state: any) {
  const claims = state.claims ?? [];
  for (const c of claims) {
    if (c.verificationMethod === "formal") throw new Error("Formal verification unavailable: no executed proof-kernel backend is configured");
    if (c.kind === "established" && (!c.coverage.complete || c.coverage.missingObligations.length || !["exact-check", "formal"].includes(c.verificationMethod) || c.reviewStatus !== "accepted")) throw new Error("Established claim lacks complete independently checked coverage");
    if (["conjecture", "open_question"].includes(c.kind) && c.coverage.complete) throw new Error("A conjecture or open question cannot have complete proof coverage");
    if (c.verificationMethod === "empirical" && c.kind === "established") throw new Error("Empirical checks cannot establish a general claim");
  }
  for (const id of state.acceptedClaimIds ?? []) {
    const c = claims.find((c: any) => c.id === id);
    if (!c || c.kind !== "established" || c.validityStatus !== "current" || !c.coverage.complete) throw new Error("Accepted set contains a missing, stale or unestablished claim");
  }
  for (const task of state.tasks ?? []) {
    if (task.taskOutcome === "established" && !claims.some((c: any) => c.authorTaskId === task.id && c.kind === "established" && c.validityStatus === "current")) throw new Error("Task outcome established without a current established claim");
    if (task.taskOutcome === "refuted" && !(state.refutedProblemIds ?? []).includes(task.problemId)) throw new Error("Task refutation lacks an independently checked original-goal refutation");
  }
}
