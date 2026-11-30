import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

test("optional wallclock runner requires opt-in and thirty real minutes; its short control self-test never claims endurance", { timeout: 20000 }, () => {
  const run = (...args: string[]) => spawnSync(process.execPath, ["scripts/research-wallclock.mjs", ...args], { encoding: "utf8", timeout: 15000 });
  const disabled = run(); assert.equal(disabled.status, 0); assert.equal(JSON.parse(disabled.stdout).status, "not_run"); assert.equal(JSON.parse(disabled.stdout).modelRequests, 0);
  const refused = run("--run", "--minutes", "0.01"); assert.equal(refused.status, 2); assert.match(refused.stderr, /30/); assert.equal(refused.stdout, "");
  const result = run("--self-test"); assert.equal(result.status, 0, result.stderr); const receipt = JSON.parse(readFileSync(JSON.parse(result.stdout).receipt, "utf8"));
  assert.equal(receipt.status, "self_test_passed_not_endurance"); assert.equal(receipt.satisfiesThirtyMinutes, false); assert.equal(receipt.virtualTime, false); assert.ok(receipt.actualDurationMs >= 4000); assert.ok(receipt.actualDurationMs < 1800000); assert.ok(receipt.pauses > 0 && receipt.resumes > 0); assert.ok(receipt.injectedFaults > 0); assert.ok(receipt.actualWorkers > 0); assert.equal(receipt.liveRequests, 0);
});
