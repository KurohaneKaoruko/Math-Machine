import { researchEngineFixture, researchEngineDriver } from "./research-engine.js";
import { RunLock } from "../../src/storage/lock.js";
import { runResearchEngine } from "../../src/research/epoch.js";
import { invalidateResearchRecord } from "../../src/research/validity.js";
import { applyResourceGrant } from "../../src/research/authorization.js";
import { RunControl } from "../../src/runtime/control.js";

const { store, problem } = researchEngineFixture(), lock = new RunLock(store.directory), control = new RunControl();
process.send?.({ directory: store.directory, runId: problem.runId });
// 父进程先收到目录再准许执行，故障使用生产边界中的实际 SIGKILL，不抛异常模拟。
await new Promise<void>(resolve => process.once("message", () => resolve()));
try {
  const point = process.env.MATH_MACHINE_TEST_FAULT;
  if (["validity_generation_committed", "research_grant_committed"].includes(point!)) {
    await runResearchEngine(store, { control, driverFactory: researchEngineDriver(store), afterEpoch: () => control.request("pause") });
    if (point === "validity_generation_committed") invalidateResearchRecord(store, "claim", store.list({ kind: "claim" })[0]!.id, "强杀验收撤回", { withdrawn: true });
    else applyResourceGrant(store, { schemaVersion: 1, grantId: "sigkill-grant", runId: problem.runId, expectedVersion: 0, activeTimeLimitMs: null });
  } else await runResearchEngine(store, { control, driverFactory: researchEngineDriver(store, 1, false) });
  throw new Error("故障点没有触发");
} finally { store.close(); lock.release(); }
