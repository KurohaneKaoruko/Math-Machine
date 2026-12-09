import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { createRun, type SolveOptions } from "./solve.js";
import { parseConfig, configurationForOptions, type HarnessConfig } from "../runtime/config.js";
import { createProblem } from "../domain/problems.js";
import { parseRecord } from "../domain/schemas.js";
import { parseResearchRecord, type ResearchSnapshot } from "../domain/research.js";
import type { Snapshot } from "../storage/store.js";
import { ResearchStore } from "../storage/research-store.js";
import { RunLock } from "../storage/lock.js";
import { runtimeIdentity } from "../runtime/identity.js";
import { redactor } from "../storage/redaction.js";
import { researchConfiguration, researchConfigurationDigest } from "../research/configuration.js";
import { resolveExecutionPolicy } from "../research/policy.js";
import { initializeResearchAuthorization } from "../research/authorization.js";
import { researchSnapshot } from "../research/snapshot.js";
import { runResearchEngine } from "../research/epoch.js";
import { checkpointResearch } from "../research/exports.js";
import type { RunEvent } from "../api/types.js";

export interface ResearchOptions extends Omit<SolveOptions, "onEvent" | "strategy"> { onEvent?: (event: Readonly<RunEvent>) => void }
export function effectiveResearchConfiguration(options: ResearchOptions): HarnessConfig {
  return configurationForOptions(options, "research");
}
function publish(listener: ResearchOptions["onEvent"], event: RunEvent) { try { listener?.(event); } catch { /* 订阅者不能改变运行。 */ } }
export async function executeContinuousResearch(store: ResearchStore, options: Pick<ResearchOptions, "driverFactory" | "signal" | "control" | "onEvent">) {
  store.onCommit = event => publish(options.onEvent, { schemaVersion: 2, runId: store.head().runId, type: event.type, sequence: event.sequence, stateVersion: event.sequence, commitHash: event.hash, changedRecords: event.changes.length });
  const checkpointer = checkpointResearch(store, { onError: error => publish(options.onEvent, { schemaVersion: 2, runId: store.head().runId, type: "export_failed", sequence: store.head().stateVersion, stateVersion: store.head().stateVersion, commitHash: store.head().lastCommitHash, changedRecords: 0 }) });
  try { await runResearchEngine(store, { driverFactory: options.driverFactory, signal: options.signal, control: options.control, onProgress: event => publish(options.onEvent, event) }); }
  finally { await checkpointer.stop(); }
  return researchSnapshot(store);
}
export function research(options: ResearchOptions & { execution: { mode: "bounded" } }): Promise<Snapshot>;
export function research(options: ResearchOptions): Promise<ResearchSnapshot | Snapshot>;
export async function research(options: ResearchOptions) {
  const config = effectiveResearchConfiguration(options);
  if (config.execution?.mode === "bounded") return createRun({ ...options, config, execution: { ...config.execution, mode: "bounded" }, onEvent: event => publish(options.onEvent, event) }, "research");
  if (existsSync(options.directory)) { if (readdirSync(options.directory).length) throw new Error("New run directory must be empty; use resume for existing runs"); }
  else mkdirSync(options.directory, { recursive: true, mode: 0o700 });
  const lock = new RunLock(options.directory); let store: ResearchStore | undefined;
  try {
    const names = [...(config.redactEnvNames ?? []), ...(config.provider.mode === "live" ? [config.provider.apiKeyEnv] : [])], sanitize = redactor(names.map(name => process.env[name] ?? ""), process.env, { truncatePublicText: false, preserveStructuralPaths: true });
    const sealedConfig = parseConfig(sanitize(config)), policy = resolveExecutionPolicy(sealedConfig, "research");
    store = new ResearchStore(options.directory, { sanitize, storage: policy.storage });
    const runId = options.runId ?? `run-${randomUUID()}`; if (!/^run-[a-zA-Z0-9-]{1,80}$/.test(runId)) throw new Error("Invalid run ID");
    const problem = createProblem(options.problem, runId, "research"), branch = parseRecord("Branch", { schemaVersion: 1, id: `${runId}-branch1`, runId, problemId: problem.id, version: 1, assumptions: problem.assumptions, coverage: "pending", validityStatus: "current" });
    const head = parseResearchRecord("ResearchHead", { schemaVersion: 2, runId, stateVersion: 0, identity: runtimeIdentity(), execution: "continuous", lifecycle: "created", mathematicalOutcome: "unresolved", terminationReason: null, suspensionReason: null, rootProblemId: problem.id, epochNumber: 0, currentEpochId: null, selectionOrdinal: 0, controlVersion: 0, validityGeneration: 0, authorizationVersion: 0, configurationDigest: researchConfigurationDigest(sealedConfig), lastCommitHash: "0".repeat(64), nextWakeAt: null, lastProgressAt: null, clock: { activeMs: 0, runningSince: null }, counts: { records: 0, revisions: 0, epochs: 0, routes: 0, tasks: 0, claims: 0, evidence: 0 } });
    store.initialize(head, [{ kind: "problem", id: problem.id, data: problem }, { kind: "branch", id: branch.id, data: branch }, { kind: "configuration", id: "configuration", data: researchConfiguration(sealedConfig) }]);
    initializeResearchAuthorization(store, policy); return await executeContinuousResearch(store, options);
  } finally { store?.close(); lock.release(); }
}
