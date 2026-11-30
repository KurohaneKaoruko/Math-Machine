import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { inspect, parseConfig, parseProblemInput } from "../../src/api/index.js";
import { resolveExecutionPolicy } from "../../src/research/policy.js";

test("documented long Mock configuration preserves finite epochs and original explicit cumulative time, with a controllable external API example", { timeout: 20000 }, () => {
  const short = parseConfig(JSON.parse(readFileSync("configs/harness.mock.json", "utf8"))), long = parseConfig(JSON.parse(readFileSync("configs/harness.continuous.mock.json", "utf8")));
  assert.equal(short.activeTimeLimitMs, 120000); assert.equal(resolveExecutionPolicy(short, "research").activeTimeLimitMs, 120000);
  const policy = resolveExecutionPolicy(long, "research"); assert.equal(policy.activeTimeLimitMs, null); assert.equal(policy.budget.global.timeMs, null); assert.equal(policy.epoch.activeTimeLimitMs, 120000); assert.equal(policy.allowUnboundedSpend, false);
  const problem = parseProblemInput(JSON.parse(readFileSync("examples/new-harness/exploration.json", "utf8"))); assert.equal(problem.goal?.kind, "explore");
  const directory = join(mkdtempSync(join(tmpdir(), "mm-example-test-")), "run"), result = spawnSync(process.execPath, ["examples/new-harness/continuous.mjs", directory], { encoding: "utf8", timeout: 15000 });
  assert.equal(result.error, undefined); assert.equal(result.status, 0, result.stderr);
  const receipt = JSON.parse(result.stdout); assert.equal(receipt.schemaVersion, 2); assert.equal(receipt.lifecycle, "cancelled"); assert.notEqual(receipt.mathematicalOutcome, "established"); assert.ok(receipt.usage.modelRequests > 0); assert.ok(receipt.events.length > 0); assert.equal(receipt.liveRequests, 0); assert.equal(receipt.virtualTime, false); assert.equal(inspect(directory).exportStatus.current, true);
});
