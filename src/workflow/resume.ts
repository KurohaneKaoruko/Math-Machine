import { randomUUID } from "node:crypto";
import { compile, map, obj } from "@earendil-works/pi-schema";
import { DomainSchema, parseRecord, type Domain } from "../domain/schemas.js";
import { appendInterpretation } from "../domain/problems.js";
import { RunStore, type StoredEvent } from "../storage/store.js";
import { RunLock } from "../storage/lock.js";
import { exportRun } from "../storage/exports.js";
import { finishBranches, failRun, type DriverFactory } from "./solve.js";
import { validateRecovery } from "../runtime/recovery.js";
import { RunControl, attachControl, combinedSignal } from "../runtime/control.js";
import { clockTransition, timeSignal, checkTime } from "../runtime/clock.js";
import { watchControlChannel } from "../runtime/control-channel.js";
import { redactor } from "../storage/redaction.js";
import { runFormat } from "../storage/format.js";
import { resumeContinuousResearch } from "./research-resume.js";
import type { RunEvent } from "../api/types.js";
export interface ResumeOptions { directory: string; driverFactory: DriverFactory; answers?: { domains: Record<string, Domain> }; resourceGrant?: unknown; signal?: AbortSignal; control?: RunControl; onEvent?: (event: Readonly<RunEvent>) => void }
const AnswersSchema = obj({ domains: map(DomainSchema) });
function validateAnswers(state: any, options: ResumeOptions) {
  if (!state.clarification) { if (options.answers) throw new Error("No clarification is awaiting answers"); return; }
  if (!options.answers || !compile(AnswersSchema).check(options.answers)) throw new Error("Structured answers.domains are required");
  const problem = state.problems.find((p: any) => p.id === state.clarification.problemId);
  if (problem.ambiguities.some((a: string) => !a.startsWith("domain:") || !options.answers!.domains[a.slice(7)] || options.answers!.domains[a.slice(7)]!.kind === "unspecified")) throw new Error("Answers do not resolve all material ambiguities");
  if (Object.keys(options.answers.domains).some(v => problem.variables[v]?.kind !== "unspecified")) throw new Error("Clarification cannot overwrite an already explicit domain");
}
function validateUnknownEffects(state: any) {
  const unknown = state.attempts.filter((a: any) => a.kind !== "model" && a.replay === "never" && ["running", "unknown"].includes(a.executionStatus));
  if (unknown.length) throw new Error(`Manual reconciliation required for replay=never attempts: ${unknown.map((a: any) => a.id).join(",")}; no automatic replay is allowed`);
}
export async function resume(options: ResumeOptions) {
  if (runFormat(options.directory) === 2) return resumeContinuousResearch(options);
  return resumeBounded(options);
}
async function resumeBounded(options: ResumeOptions) {
  if (options.resourceGrant) throw new Error("ResourceGrant requires schema 2 continuous research; schema 1 cannot be implicitly migrated");
  const inspect = new RunStore(options.directory, true);
  try { const { state } = validateRecovery(inspect); validateAnswers(state, options); validateUnknownEffects(state); } finally { inspect.close(); }
  const previous = new RunStore(options.directory, true); let secretNames: string[]; try { secretNames = previous.snapshot().redactEnvNames ?? []; } finally { previous.close(); }
  const lock = new RunLock(options.directory), store = new RunStore(options.directory, false, redactor(secretNames.map(name => process.env[name] ?? ""), process.env, { preserveStructuralPaths: true })), control = options.control ?? new RunControl(); let stopControl: (() => void) | undefined;
  store.onCommit = options.onEvent;
  try {
    const { state } = validateRecovery(store); validateAnswers(state, options); validateUnknownEffects(state);
    if (state.clarification) {
      const problem = appendInterpretation(store, state.clarification.problemId, options.answers!.domains);
      const branch = parseRecord("Branch", { schemaVersion: 1, id: `${state.runId}-branch-${randomUUID()}`, runId: state.runId, problemId: problem.id, version: 1, assumptions: problem.assumptions, coverage: "pending", validityStatus: "current" });
      store.update("clarification_answered", { answers: options.answers, problemId: problem.id }, s => {
        for (const b of s.branches) if (b.problemId === state.clarification.problemId) b.validityStatus = "stale";
        s.branches.push(branch); s.clarification = null;
      });
    }
    store.update("recovery_reconciled", {}, s => {
      for (const attempt of s.attempts) if (attempt.executionStatus === "running") {
        attempt.executionStatus = "unknown"; attempt.usageKnown = false;
        const r = s.ledger.reservations.find((r: any) => r.id === s.attemptReservations[attempt.id]); if (r.status === "reserved") { r.status = "unknown"; r.charged = r.demand; r.source = "interrupted_unknown_result"; }
      }
      for (const task of s.tasks) if (!["succeeded"].includes(task.executionStatus) && !s.staleTaskIds?.includes(task.id)) {
        if (task.outputIds.length) task.executionStatus = "succeeded";
        else if (s.branches.some((b: any) => b.id === task.branchId && b.validityStatus === "current")) task.executionStatus = "pending";
      }
      s.lifecycle = "running"; s.terminationReason = null; s.recovering = true;
    });
    attachControl(store, control); stopControl = watchControlChannel(store, control); clockTransition(store, true);
    const signal = combinedSignal(options.signal, control.signal, timeSignal(store.snapshot()));
    try { checkTime(store.snapshot()); await finishBranches(store, { ...options, signal }); } catch (error) { failRun(store, error, signal); }
    clockTransition(store, false); store.verify(); exportRun(store); return store.snapshot();
  } finally { stopControl?.(); control.detach(); store.close(); lock.release(); }
}
