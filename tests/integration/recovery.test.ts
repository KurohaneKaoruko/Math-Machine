import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { inspectRun } from "../../src/runtime/control-channel.js";
import { RunStore } from "../../src/storage/store.js";
import { resume, demoDriverFactory } from "../../src/api/index.js";
test("real process death after committed tool output resumes with cache reuse and one candidate, not a second worker execution", { timeout: 15000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), "mm-recover-"));
  const child = spawn(process.execPath, ["tests/fixtures/recovery-process.mjs", directory], { env: { ...process.env, NODE_ENV: "test", MATH_MACHINE_TEST_FAULT: "tool_committed" }, stdio: "ignore" });
  const signal = await new Promise<string | null>(r => child.on("exit", (_code, signal) => r(signal)));
  assert.equal(signal, "SIGKILL"); const before = inspectRun(directory); assert.equal(before.evidence.length, 1); assert.equal(before.claims.length, 0);
  const result = await promisify(execFile)(process.execPath, ["tests/fixtures/recovery-process.mjs", directory, "resume"]);
  assert.equal(JSON.parse(result.stdout).mathematicalOutcome, "established"); const after = inspectRun(directory);
  assert.equal(after.claims.length, 1); assert.equal(after.tasks.filter((t: any) => t.role === "orchestrator").length, 1);
  assert.equal(after.attempts.filter((a: any) => a.kind === "math_tool" && a.parameters.operation === "solve").length, 1);
  assert.equal(after.acceptedClaimIds.length, 1); assert.ok(after.attempts.length > before.attempts.length);
});
test("unknown model intents keep their original reservation and a fresh attempt has a new identity", { timeout: 15000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), "mm-unknown-model-"));
  const child = spawn(process.execPath, ["tests/fixtures/recovery-process.mjs", directory], { env: { ...process.env, NODE_ENV: "test", MATH_MACHINE_TEST_FAULT: "model_intent" }, stdio: "ignore" });
  await new Promise(r => child.on("exit", r)); const before = inspectRun(directory), id = before.attempts[0].id;
  const original = before.ledger.reservations.find((r: any) => r.id === before.attemptReservations[id]);
  const state = await resume({ directory, driverFactory: demoDriverFactory }); assert.ok(state.schemaVersion === 1); assert.equal(state.mathematicalOutcome, "established", state.error);
  assert.equal(state.attempts.find((a: any) => a.id === id).executionStatus, "unknown");
  const retained = state.ledger.reservations.find((r: any) => r.id === original.id);
  assert.equal(retained.status, "unknown"); assert.deepEqual(retained.charged, original.demand);
  assert.notEqual(state.attempts[1].id, id);
});
test("unknown non-replayable side effects fail closed without any reconciliation write or automatic replay", async () => {
  const directory = mkdtempSync(join(tmpdir(), "mm-never-replay-"));
  const child = spawn(process.execPath, ["tests/fixtures/recovery-process.mjs", directory], { env: { ...process.env, NODE_ENV: "test", MATH_MACHINE_TEST_FAULT: "model_intent" }, stdio: "ignore" });
  await new Promise(r => child.on("exit", r)); const store = new RunStore(directory);
  try {
    store.update("test_external_effect", {}, s => { s.attempts[0].kind = "domain_tool"; s.attempts[0].replay = "never"; }); const version = store.snapshot().stateVersion;
    await assert.rejects(resume({ directory, driverFactory: demoDriverFactory }), /Manual reconciliation.*replay=never/);
    assert.equal(store.snapshot().stateVersion, version);
  } finally { store.close(); }
});
test("recovery creates fresh prompt-based Pi history from public state and never resurrects stale evidence", { timeout: 15000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), "mm-public-recovery-"));
  const child = spawn(process.execPath, ["tests/fixtures/recovery-process.mjs", directory], { env: { ...process.env, NODE_ENV: "test", MATH_MACHINE_TEST_FAULT: "tool_committed" }, stdio: "ignore" });
  await new Promise(r => child.on("exit", r)); const store = new RunStore(directory), oldId = store.snapshot().evidence[0].id;
  store.update("test_stale_evidence", {}, s => { s.evidence[0].validityStatus = "stale"; }); store.close();
  let fresh = false;
  const state = await resume({ directory, driverFactory: (task, context) => {
    const driver = demoDriverFactory(task, context); let first = true;
    return { ...driver, streamFn: (model, transcript, request) => {
      if (task.role === "solver" && first) { first = false; assert.ok(!transcript.messages.some(m => m.role === "assistant")); assert.ok(!JSON.stringify(context).includes(oldId)); assert.equal((context.feedback as any).recovery.newAgent, true); fresh = true; }
      return driver.streamFn(model, transcript, request);
    } };
  } });
  assert.ok(state.schemaVersion === 1); assert.equal(state.mathematicalOutcome, "established", state.error); assert.equal(fresh, true); assert.equal(state.evidence.find((e: any) => e.id === oldId).validityStatus, "stale");
  assert.ok(!state.claims[0].evidenceIds.includes(oldId));
});
