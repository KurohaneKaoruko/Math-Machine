import type { ResearchHead } from "../../src/domain/research.js";
import { runtimeIdentity } from "../../src/runtime/identity.js";
import { scriptedDriver } from "../../src/agents/runner.js";

/** 纯脚本模型明确声明模拟窗口；不修改真实模型元数据或绕过完整请求容量检查。 */
export function scriptedResearchDriver(...args: Parameters<typeof scriptedDriver>) {
  const driver = scriptedDriver(...args);
  return { ...driver, model: { ...driver.model, contextWindow: 1048576 } };
}

export function researchHead(runId = "run-research"): ResearchHead {
  return { schemaVersion: 2, runId, stateVersion: 0, identity: runtimeIdentity(), execution: "continuous", lifecycle: "created", mathematicalOutcome: "unresolved", terminationReason: null, suspensionReason: null, rootProblemId: "problem-1", epochNumber: 0, currentEpochId: null, selectionOrdinal: 0, controlVersion: 0, validityGeneration: 0, authorizationVersion: 0, configurationDigest: "a".repeat(64), lastCommitHash: "0".repeat(64), nextWakeAt: null, lastProgressAt: null, clock: { activeMs: 0, runningSince: null }, counts: { records: 0, revisions: 0, epochs: 0, routes: 0, tasks: 0, claims: 0, evidence: 0 } };
}
