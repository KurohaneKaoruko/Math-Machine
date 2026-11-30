import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { solve, inspect, parseConfig, configuredOptions } from "../../src/api/index.js";
import { mathFixtures } from "../../src/evaluation/suite.js";
test("explicit opt-in live Provider produces actual responses, a solver mathematics call and auditable reports", { timeout: 180000 }, async t => {
  if (process.env.MATH_MACHINE_LIVE !== "1") { t.skip("blocked: set MATH_MACHINE_LIVE=1 and MATH_MACHINE_LIVE_CONFIG; no live model was invoked"); return; }
  if (!process.env.MATH_MACHINE_LIVE_CONFIG) { t.skip("blocked: missing MATH_MACHINE_LIVE_CONFIG JSON path"); return; }
  const config = parseConfig(JSON.parse(readFileSync(process.env.MATH_MACHINE_LIVE_CONFIG, "utf8")));
  if (config.provider.mode !== "live") throw new Error("Live test rejects Mock configuration");
  if (!process.env[config.provider.apiKeyEnv]?.trim()) { t.skip(`blocked: set credential environment ${config.provider.apiKeyEnv}; never put credentials in JSON`); return; }
  if (config.budget?.global.costUsd == null || !config.activeTimeLimitMs) throw new Error("Live acceptance requires explicit hard cost and active-time budgets");
  const directory = mkdtempSync(join(process.env.MATH_MACHINE_LIVE_RUN_ROOT ?? tmpdir(), "mm-live-")), state = await solve(configuredOptions(config, directory, mathFixtures[0]!.problem));
  assert.equal(state.lifecycle, "completed", state.error); assert.equal(state.mathematicalOutcome, "established", state.error);
  assert.ok(state.attempts.some((a: any) => a.kind === "model" && a.origin === "live" && a.executionStatus === "succeeded"));
  assert.ok(state.attempts.some((a: any) => a.kind === "math_tool" && state.tasks.find((task: any) => task.id === a.taskId)?.role === "solver"));
  assert.ok(state.evidence.length); assert.ok(state.roleSessions.every((s: any) => s.origin === "live"));
  assert.equal(inspect(directory).exportStatus.current, true); assert.ok(state.artifacts.length > 0);
  assert.ok(readFileSync(join(directory, "report.md"), "utf8").includes(state.runId));
  t.diagnostic(`Actual live run: ${directory}`);
});
