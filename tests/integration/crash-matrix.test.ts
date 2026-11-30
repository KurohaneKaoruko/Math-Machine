import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { resume, demoDriverFactory } from "../../src/api/index.js";
import { inspectRun } from "../../src/runtime/control-channel.js";
import { RunStore } from "../../src/storage/store.js";
import { exportStatus, rebuildRunExports } from "../../src/storage/exports.js";
test("real SIGKILL matrix covers intent, artifact, database and partial export boundaries", { timeout: 30000 }, async () => {
  for (const point of ["before_tool_intent", "tool_intent", "artifact_persisted", "tool_committed", "candidate_committed", "report_export"]) {
    const directory = mkdtempSync(join(tmpdir(), `mm-crash-${point}-`));
    const child = spawn(process.execPath, ["tests/fixtures/recovery-process.mjs", directory], { env: { ...process.env, NODE_ENV: "test", MATH_MACHINE_TEST_FAULT: point }, stdio: "ignore" });
    const signal = await new Promise(r => child.once("exit", (_code, signal) => r(signal))); assert.equal(signal, "SIGKILL", point);
    const before = inspectRun(directory);
    let state;
    if (point === "report_export") {
      const reader = new RunStore(directory, true); try { assert.equal(exportStatus(reader).current, false); } finally { reader.close(); }
      rebuildRunExports(directory); state = inspectRun(directory); assert.equal(state.stateVersion, before.stateVersion);
    } else state = await resume({ directory, driverFactory: demoDriverFactory });
    assert.ok(state.schemaVersion === 1); assert.equal(state.lifecycle, "completed", `${point}: ${state.error}`); assert.equal(state.mathematicalOutcome, "established", `${point}: ${state.error}`);
    assert.equal(state.claims.length, 1, point);
    const solveCount = state.attempts.filter((a: any) => a.kind === "math_tool" && a.parameters.operation === "solve").length;
    assert.equal(solveCount, ["tool_intent", "artifact_persisted"].includes(point) ? 2 : 1, point);
    const reader = new RunStore(directory, true); try { assert.equal(exportStatus(reader).current, true); reader.verify(); } finally { reader.close(); }
  }
});
