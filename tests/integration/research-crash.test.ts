import assert from "node:assert/strict";
import test from "node:test";
import { fork } from "node:child_process";
import { once } from "node:events";
import { ResearchStore } from "../../src/storage/research-store.js";
import { withRecoveredResearch, activateRecoveredResearch } from "../../src/research/recovery.js";
import { runResearchEngine } from "../../src/research/epoch.js";
import { applyResourceGrant } from "../../src/research/authorization.js";
import { researchValidity } from "../../src/research/validity.js";
import { readResearchNotes } from "../../src/research/notes.js";
import { researchEngineDriver } from "../fixtures/research-engine.js";

for (const point of ["research_epoch_opened", "research_epoch_closed", "model_intent", "tool_intent", "tool_committed", "research_note_committed", "validity_generation_committed", "research_grant_committed"]) test(`actual SIGKILL at ${point} preserves the original committed cursor, accounting and audit trail`, { timeout: 15000 }, async () => {
  const child = fork(new URL("../fixtures/research-crash.js", import.meta.url), [], { env: { ...process.env, NODE_ENV: "test", MATH_MACHINE_TEST_FAULT: point }, stdio: ["ignore", "ignore", "pipe", "ipc"] }); let stderr = ""; child.stderr!.on("data", chunk => { stderr += chunk; });
  let directory: string;
  try {
    const [ready] = await once(child, "message"); directory = ready.directory; const stopped = once(child, "exit"); child.send({ run: true }); const [code, signal] = await stopped;
    assert.equal(code, null, stderr); assert.equal(signal, "SIGKILL", stderr);
    const inspect = new ResearchStore(directory, { readOnly: true }); let before: ReturnType<ResearchStore["head"]>, evidence: any[], settled: any[], reserved: any[];
    try { inspect.audit(); before = inspect.head(); evidence = inspect.list({ kind: "evidence" }); settled = inspect.list({ kind: "reservation" }).filter(row => row.data.status !== "reserved"); reserved = inspect.list({ kind: "reservation" }).filter(row => row.data.status === "reserved"); } finally { inspect.close(); }
    await withRecoveredResearch(directory, async store => {
      assert.equal(store.head().runId, before.runId); assert.equal(store.head().rootProblemId, before.rootProblemId);
      for (const row of settled) assert.equal(store.get("reservation", row.id)!.revision, row.revision, "已结算不能再次结算");
      for (const row of reserved.filter(row => row.data.kind === "model")) { const current = store.get("reservation", row.id)!; assert.equal(current.data.status, "unknown"); assert.deepEqual(current.data.charged, row.data.demand); }
      for (const row of evidence) assert.equal(store.get("evidence", row.id)!.sha256, row.sha256);
      if (point === "validity_generation_committed") {
        assert.equal(store.head().validityGeneration, before.validityGeneration); assert.equal(store.readView(view => researchValidity({ head: view.head(), get: view.get }).pendingJobs), 0);
        const claim = store.list({ kind: "claim" })[0]!.data; assert.equal(claim.validityStatus, "withdrawn"); assert.equal(readResearchNotes(store, { runId: claim.runId, problemId: claim.problemId, branchId: claim.branchId })[0]!.current, false);
      } else {
        if (point === "research_grant_committed") { assert.equal(store.head().authorizationVersion, 1); const result = applyResourceGrant(store, { schemaVersion: 1, grantId: "sigkill-grant", runId: before.runId, expectedVersion: 0, activeTimeLimitMs: null }); assert.equal(result.duplicate, true); assert.equal(result.head.authorizationVersion, 1); }
        const computations = store.list({ kind: "attempt" }).filter(row => row.data.kind === "math_tool" && row.data.executionStatus === "succeeded");
        activateRecoveredResearch(store); await runResearchEngine(store, { driverFactory: researchEngineDriver(store, 1, false) });
        const epochs = point === "research_grant_committed" ? 2 : 1;
        assert.equal(store.head().lifecycle, "completed"); assert.equal(store.head().epochNumber, epochs); assert.equal(store.list({ kind: "epoch" }).length, epochs); assert.equal(store.list({ kind: "note" }).length, epochs);
        for (const computation of computations) assert.equal(store.list({ kind: "attempt" }).filter(row => row.data.kind === "math_tool" && row.data.executionStatus === "succeeded" && row.data.key === computation.data.key).length, 1, "相同请求的已提交纯计算应复用；其他独立核验仍须执行");
        for (const row of evidence) assert.equal(store.get("evidence", row.id)!.sha256, row.sha256);
      }
      store.audit();
    });
  } finally { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); }
});
