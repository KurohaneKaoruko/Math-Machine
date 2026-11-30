import { researchEngineDriver, researchEngineFixture } from "./research-engine.js";
import { openResearchEpoch, beginResearchEpoch } from "../../src/research/controller.js";
import { executeResearchEpoch } from "../../src/research/epoch.js";
import { commitResearchCompletion } from "../../src/research/completion.js";
import { RunLock } from "../../src/storage/lock.js";
import { ResearchStore } from "../../src/storage/research-store.js";
import { attachControl, RunControl } from "../../src/runtime/control.js";
import { watchControlChannel } from "../../src/runtime/control-channel.js";
import { requestResearchControlAtDirectory } from "../../src/research/control-channel.js";
import { applyResourceGrant } from "../../src/research/authorization.js";
import { requestResearchControl, finishResearchControl } from "../../src/research/lifecycle.js";
import { readGateInput, commitGateDecision, type GateDecision } from "../../src/verification/gate-repository.js";

const mode = process.argv[2];
if (mode === "control") {
  process.send?.(await requestResearchControlAtDirectory(process.argv[3]!, process.argv[4] as "pause" | "cancel")); process.disconnect?.();
} else if (mode === "grant") {
  const lock = new RunLock(process.argv[3]!); const store = new ResearchStore(process.argv[3]!);
  try { const result = applyResourceGrant(store, JSON.parse(process.argv[4]!)); process.send?.({ authorizationVersion: result.head.authorizationVersion, duplicate: result.duplicate }); } finally { store.close(); lock.release(); process.disconnect?.(); }
} else {
  const { store, problem } = researchEngineFixture(), lock = new RunLock(store.directory), control = new RunControl();
  const epoch = openResearchEpoch(store)!; beginResearchEpoch(store, epoch.id); await executeResearchEpoch(store, epoch, { driverFactory: researchEngineDriver(store, 1, false) });
  const claim = store.list({ kind: "claim" })[0]!.data, branch = store.get("branch", claim.branchId)!.data;
  const scope = { runId: problem.runId, problemId: problem.id, branchId: branch.id, taskId: claim.authorTaskId, assumptions: branch.assumptions, allowedTools: ["math_calculate"], seed: 1, epochId: epoch.id };
  const gateInput = readGateInput(store, claim.id, scope), oldDecision: GateDecision = { accepted: true, conflict: false, exact: true, empirical: false, gaps: [], checked: claim.coverage.checkedObligations, evidenceIds: claim.evidenceIds, counterexamples: [], originalNegation: false };
  attachControl(store, control); const stop = watchControlChannel(store, control);
  store.onCommit = event => { if (event.type === "research_control_requested") process.send?.({ controlled: true, lifecycle: store.head().lifecycle, controlVersion: store.head().controlVersion }); };
  process.send?.({ ready: true, directory: store.directory, runId: problem.runId, requests: store.usage("global", problem.runId).modelRequests });
  process.on("message", (message: any) => {
    try {
      if (message.command === "finalize") { const result = commitResearchCompletion(store); process.send?.({ finalized: true, complete: result.complete, head: store.head(), requests: store.usage("global", problem.runId).modelRequests }); }
      if (message.command === "late-gate") { const before = store.get("claim", claim.id)!.sha256, committed = commitGateDecision(store, gateInput, oldDecision, scope); process.send?.({ lateGate: true, committed, unchanged: before === store.get("claim", claim.id)!.sha256 }); }
      if (message.command === "pause") { requestResearchControl(store, "pause"); finishResearchControl(store); process.send?.({ paused: true, head: store.head() }); }
      if (message.command === "grant") { const result = applyResourceGrant(store, message.grant); process.send?.({ granted: true, head: result.head, duplicate: result.duplicate }); }
      if (message.command === "close") { stop(); control.detach(); store.close(); lock.release(); process.disconnect?.(); }
    } catch (error) { process.send?.({ rejected: String(error), head: store.head() }); }
  });
}
