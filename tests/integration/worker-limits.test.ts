import test from "node:test";
import assert from "node:assert/strict";
import { runMath, WorkerError } from "../../src/tools/worker.js";

const request = { operation: "handshake" };
async function expectStopped(promise: ReturnType<typeof runMath>, reason: string) {
  try { await promise; assert.fail("Expected bounded failure"); }
  catch (error) {
    assert.ok(error instanceof WorkerError); assert.equal(error.reason, reason);
    if (error.execution.pid > 0) assert.throws(() => process.kill(error.execution.pid, 0), /ESRCH/);
  }
}
test("actual worker wall timeout, output limit and cancellation clean the process group", async () => {
  await expectStopped(runMath(request, { limits: { wallMs: 1 } }), "timed_out");
  await expectStopped(runMath(request, { limits: { maxOutputBytes: 32 } }), "output_limit");
  const controller = new AbortController();
  const pending = runMath(request, { signal: controller.signal });
  setTimeout(() => controller.abort(), 10);
  await expectStopped(pending, "cancelled");
});
test("mandatory address-space restriction is applied before loading mathematics", async () => {
  const handshake = await runMath(request);
  assert.deepEqual(handshake.result.enforcedLimits, { cpu: [6, 6], memory: [536870912, 536870912], file: [1048576, 1048576], descriptors: [32, 32] });
  await assert.rejects(runMath(request, { limits: { memoryMiB: 16 } }), WorkerError);
  await assert.rejects(runMath(request, { limits: { cpuSeconds: 0 } }), /Invalid mandatory/);
  await assert.rejects(runMath({ operation: "handshake", enormous: "x".repeat(300_000) }), /input byte limit/);
});
